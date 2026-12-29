import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, notFound } from '../../common/errors';
import { staffNames } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import { type Actor, can } from '../auth/actor';
import { BooksService, docNo } from '../books/books.service';
import type {
  BatchDto,
  InventoryDto,
  InventoryStatus,
  MaterialDto,
  MaterialOrderDto,
  MaterialPatchDto,
  MaterialsDto,
  MoveLineDto,
  NewMaterialDto,
  OrderStatus,
  StockMoveDto,
  StockMoveKind,
  SupplyDto,
} from './materials.dto';

export const orderNo = (seq: number) => docNo('З', seq);
export const supplyNo = (seq: number) => docNo('П', seq);
export const moveNo = (seq: number) => docNo('М', seq);
export const inventoryNo = (seq: number) => docNo('И', seq);

/** Управляющая: видит закупочные цены, согласует заказы, проверяет подсчёт. */
export const seesCost = (actor: Actor) => can(actor, 'materials.cost.view');

export interface MaterialRow {
  id: string;
  name: string;
  packSize: number;
  medicine: boolean;
  packPriceKop: number;
}

/** Справочник материалов, склады и всё, что показывает раздел (МАТ-01, МАТ-08). */
@Injectable()
export class CatalogService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly books: BooksService,
  ) {}

  // ---------------------------------------------------------------- чтение

  async view(actor: Actor): Promise<MaterialsDto> {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => ({
        materials: await this.materials(trx, actor),
        warehouses: await trx.selectFrom('warehouse').select(['id', 'name']).where('clinic_id', '=', actor.clinicId).orderBy('sort_order').orderBy('created_at').execute(),
        suppliers: await this.books.supplierNames(trx, actor.clinicId),
        batches: await this.batches(trx, actor),
        orders: await this.orders(trx, actor),
        supplies: await this.supplies(trx, actor),
        moves: await this.moves(trx, actor),
        inventories: await this.inventories(trx, actor),
      }));
  }

  private async materials(trx: Trx, actor: Actor): Promise<MaterialDto[]> {
    const rows = await trx.selectFrom('material').selectAll().where('clinic_id', '=', actor.clinicId).orderBy('category').orderBy('name').execute();
    return rows.map((m) => ({ id: m.id, name: m.name, category: m.category, unit: m.unit, packUnit: m.pack_unit, packSize: m.pack_size, minQty: m.min_qty, medicine: m.is_medicine, ...price(actor, m.pack_price_kop) }));
  }

  private async batches(trx: Trx, actor: Actor): Promise<BatchDto[]> {
    const rows = await trx
      .selectFrom('stock_batch as b')
      .innerJoin('supply_line as l', 'l.id', 'b.supply_line_id')
      .innerJoin('warehouse as w', 'w.id', 'b.warehouse_id')
      .select(['b.id', 'b.warehouse_id', 'b.qty', 'b.supply_line_id', 'l.material_id', 'l.lot', 'l.expiry', 'l.pack_price_kop'])
      .where('w.clinic_id', '=', actor.clinicId)
      .where('b.qty', '>', 0)
      .orderBy('l.material_id')
      .orderBy(sql`l.expiry NULLS LAST`)
      .orderBy('b.id')
      .execute();
    return rows.map((b) => ({ id: b.id, materialId: b.material_id, warehouseId: b.warehouse_id, qty: b.qty, supplyLineId: b.supply_line_id, ...lotOf(b), ...price(actor, b.pack_price_kop) }));
  }

  private async orders(trx: Trx, actor: Actor): Promise<MaterialOrderDto[]> {
    const rows = await trx.selectFrom('material_order as o').innerJoin('supplier as s', 's.id', 'o.supplier_id').selectAll('o').select('s.name as supplier').where('o.clinic_id', '=', actor.clinicId).orderBy('o.seq', 'desc').execute();
    const lines = await trx.selectFrom('material_order_line as l').innerJoin('material_order as o', 'o.id', 'l.order_id').selectAll('l').where('o.clinic_id', '=', actor.clinicId).orderBy('l.position').execute();
    const byOrder = groupBy(lines, (l) => l.order_id);
    const names = await staffNames(trx, rows.flatMap((o) => [o.created_by, o.decided_by]));
    return rows.map((o) => ({
      id: o.id,
      number: orderNo(o.seq),
      supplier: o.supplier,
      status: o.status as OrderStatus,
      lines: (byOrder.get(o.id) ?? []).map((l) => ({ materialId: l.material_id, packs: l.packs, receivedPacks: l.received_packs, ...price(actor, l.pack_price_kop) })),
      comment: o.comment ?? undefined,
      createdAt: o.created_at.toISOString(),
      createdBy: names.get(o.created_by) ?? '',
      decidedAt: o.decided_at?.toISOString(),
      decidedBy: o.decided_by ? names.get(o.decided_by) : undefined,
      reason: o.reason ?? undefined,
    }));
  }

  private async supplies(trx: Trx, actor: Actor): Promise<SupplyDto[]> {
    const rows = await trx.selectFrom('supply as s').innerJoin('supplier as p', 'p.id', 's.supplier_id').selectAll('s').select('p.name as supplier').where('s.clinic_id', '=', actor.clinicId).orderBy('s.seq', 'desc').execute();
    const lines = await trx.selectFrom('supply_line as l').innerJoin('supply as s', 's.id', 'l.supply_id').selectAll('l').where('s.clinic_id', '=', actor.clinicId).orderBy('l.position').execute();
    const bySupply = groupBy(lines, (l) => l.supply_id);
    const names = await staffNames(trx, rows.flatMap((s) => [s.created_by, s.cancelled_by]));
    return rows.map((s) => ({
      id: s.id,
      number: supplyNo(s.seq),
      date: s.date,
      supplier: s.supplier,
      invoiceNo: s.invoice_no,
      orderId: s.order_id ?? undefined,
      warehouseId: s.warehouse_id,
      lines: (bySupply.get(s.id) ?? []).map((l) => ({ id: l.id, materialId: l.material_id, packs: l.packs, ...lotOf(l), ...price(actor, l.pack_price_kop) })),
      createdBy: names.get(s.created_by) ?? '',
      createdAt: s.created_at.toISOString(),
      pricesCheckedAt: s.prices_checked_at?.toISOString(),
      cancelled: cancelledOf(s, names),
    }));
  }

  private async moves(trx: Trx, actor: Actor): Promise<StockMoveDto[]> {
    const rows = await trx.selectFrom('stock_move').selectAll().where('clinic_id', '=', actor.clinicId).orderBy('seq', 'desc').execute();
    const lots = await trx
      .selectFrom('stock_move_lot as x')
      .innerJoin('stock_move as m', 'm.id', 'x.move_id')
      .innerJoin('stock_batch as b', 'b.id', 'x.batch_id')
      .innerJoin('supply_line as l', 'l.id', 'b.supply_line_id')
      .select(['x.move_id', 'x.batch_id', 'x.to_batch_id', 'x.qty', 'l.material_id', 'l.lot', 'l.expiry'])
      .where('m.clinic_id', '=', actor.clinicId)
      .orderBy('x.position')
      .execute();
    const byMove = groupBy(lots, (x) => x.move_id);
    const names = await staffNames(trx, rows.flatMap((m) => [m.created_by, m.cancelled_by]));
    return rows.map((m) => ({
      id: m.id,
      number: moveNo(m.seq),
      kind: m.kind as StockMoveKind,
      date: m.date,
      fromId: m.from_id,
      toId: m.to_id ?? undefined,
      reason: m.reason ?? undefined,
      lines: [...groupBy(byMove.get(m.id) ?? [], (x) => x.material_id)].map(
        ([materialId, xs]): MoveLineDto => ({ materialId, qty: xs.reduce((n, x) => n + x.qty, 0), lots: xs.map((x) => ({ batchId: x.batch_id, toBatchId: x.to_batch_id ?? undefined, qty: x.qty, ...lotOf(x) })) }),
      ),
      createdBy: names.get(m.created_by) ?? '',
      createdAt: m.created_at.toISOString(),
      cancelled: cancelledOf(m, names),
    }));
  }

  private async inventories(trx: Trx, actor: Actor): Promise<InventoryDto[]> {
    const rows = await trx.selectFrom('inventory').selectAll().where('clinic_id', '=', actor.clinicId).orderBy('seq', 'desc').execute();
    const lines = await trx
      .selectFrom('inventory_line as x')
      .innerJoin('inventory as i', 'i.id', 'x.inventory_id')
      .innerJoin('stock_batch as b', 'b.id', 'x.batch_id')
      .innerJoin('supply_line as l', 'l.id', 'b.supply_line_id')
      .select(['x.inventory_id', 'x.batch_id', 'x.expected_qty', 'x.counted_qty', 'l.material_id', 'l.lot', 'l.expiry', 'l.pack_price_kop'])
      .where('i.clinic_id', '=', actor.clinicId)
      .orderBy('x.position')
      .execute();
    const byInventory = groupBy(lines, (l) => l.inventory_id);
    const names = await staffNames(trx, rows.flatMap((i) => [i.created_by, i.decided_by]));
    return rows.map((i) => ({
      id: i.id,
      number: inventoryNo(i.seq),
      date: i.date,
      warehouseId: i.warehouse_id,
      status: i.status as InventoryStatus,
      lines: (byInventory.get(i.id) ?? []).map((l) => ({ batchId: l.batch_id, materialId: l.material_id, expectedQty: l.expected_qty, countedQty: l.counted_qty, ...lotOf(l), ...price(actor, l.pack_price_kop) })),
      createdBy: names.get(i.created_by) ?? '',
      createdAt: i.created_at.toISOString(),
      decidedBy: i.decided_by ? names.get(i.decided_by) : undefined,
      reason: i.reason ?? undefined,
    }));
  }

  // ------------------------------------------------------------- справочник

  async addMaterial(actor: Actor, input: NewMaterialDto): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await this.books.lock(trx, actor);
      await this.assertNewName(trx, actor, input.name);
      const { id } = await trx
        .insertInto('material')
        .values({ clinic_id: actor.clinicId, name: input.name, category: input.category, unit: input.unit, pack_unit: input.packUnit, pack_size: input.packSize, min_qty: input.minQty, is_medicine: input.medicine ?? false })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.write(trx, actor, { action: 'create', entity: 'material', entityId: id, summary: `материал «${input.name}» добавлен` });
    });
  }

  /** Единица и размер упаковки не меняются: по ним посчитаны остатки и цены. Держит это и БД. */
  async updateMaterial(actor: Actor, id: string, input: MaterialPatchDto): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await this.books.lock(trx, actor);
      const was = await trx.selectFrom('material').selectAll().where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
      if (!was) throw notFound('Материал не найден.');
      await this.assertNewName(trx, actor, input.name, id);
      const medicine = input.medicine ?? was.is_medicine;
      await trx.updateTable('material').set({ name: input.name, category: input.category, min_qty: input.minQty, is_medicine: medicine }).where('id', '=', id).execute();
      const diff = Object.fromEntries(
        Object.entries({ name: [was.name, input.name], category: [was.category, input.category], minQty: [was.min_qty, input.minQty], medicine: [was.is_medicine, medicine] }).filter(([, [a, b]]) => a !== b),
      ) as Record<string, [string | number | boolean, string | number | boolean]>;
      await this.audit.write(trx, actor, { action: 'update', entity: 'material', entityId: id, diff, summary: `материал «${input.name}» изменён` });
    });
  }

  async addWarehouse(actor: Actor, name: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await this.books.lock(trx, actor);
      const same = await trx.selectFrom('warehouse').select('id').where('clinic_id', '=', actor.clinicId).where(sql`lower(name)`, '=', sql`lower(${name})`).executeTakeFirst();
      if (same) throw new ApiException('DUPLICATE', 'Склад с таким названием уже есть.');
      const { id } = await trx.insertInto('warehouse').values({ clinic_id: actor.clinicId, name }).returning('id').executeTakeFirstOrThrow();
      await this.audit.write(trx, actor, { action: 'create', entity: 'warehouse', entityId: id, summary: `склад «${name}» добавлен` });
    });
  }

  // ------------------------------------------- проверки для документов блока

  async rows(trx: Trx, actor: Actor, ids: string[]): Promise<Map<string, MaterialRow>> {
    const rows = await trx
      .selectFrom('material')
      .select(['id', 'name', 'pack_size as packSize', 'is_medicine as medicine', 'pack_price_kop as packPriceKop'])
      .where('clinic_id', '=', actor.clinicId)
      .where('id', 'in', ids)
      .execute();
    const found = new Map(rows.map((m) => [m.id, m]));
    if (ids.some((id) => !found.has(id))) throw notFound('Материал не найден.');
    return found;
  }

  async warehouse(trx: Trx, actor: Actor, id: string): Promise<{ id: string; name: string }> {
    const w = await trx.selectFrom('warehouse').select(['id', 'name']).where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
    if (!w) throw notFound('Склад не найден.');
    return w;
  }

  /** МАТ-07: остаток после документа подтверждён подсчётом, отменять его поздно. */
  async assertNotCounted(trx: Trx, posting: number, warehouseIds: (string | null)[]): Promise<void> {
    const later = await trx
      .selectFrom('inventory')
      .select('seq')
      .where('warehouse_id', 'in', warehouseIds.filter((id) => id !== null))
      .where('posting', '>', posting)
      .orderBy('posting')
      .limit(1)
      .executeTakeFirst();
    if (later) throw new ApiException('ALREADY_COUNTED', `После этого документа склад пересчитан (${inventoryNo(later.seq)}): отменить его нельзя.`);
  }

  private async assertNewName(trx: Trx, actor: Actor, name: string, exceptId?: string): Promise<void> {
    const same = await trx
      .selectFrom('material')
      .select('id')
      .where('clinic_id', '=', actor.clinicId)
      .where(sql`lower(name)`, '=', sql`lower(${name})`)
      .$if(exceptId !== undefined, (q) => q.where('id', '<>', exceptId!))
      .executeTakeFirst();
    if (same) throw new ApiException('DUPLICATE', 'Такой материал уже есть в справочнике.');
  }
}

/** Закупочные цены уходят только тем, у кого есть право: скрыть их на экране недостаточно. */
const price = (actor: Actor, kop: number) => (seesCost(actor) ? { packPriceKop: kop } : {});
const lotOf = (x: { lot: string; expiry: string | null }) => ({ lot: x.lot, expiry: x.expiry ?? undefined });

function cancelledOf(d: { cancelled_at: Date | null; cancelled_by: string | null; cancel_reason: string | null }, names: Map<string, string>) {
  return d.cancelled_at ? { at: d.cancelled_at.toISOString(), by: names.get(d.cancelled_by!) ?? '', reason: d.cancel_reason! } : undefined;
}

function groupBy<T>(list: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of list) {
    const group = m.get(key(x));
    if (group) group.push(x);
    else m.set(key(x), [x]);
  }
  return m;
}
