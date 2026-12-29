import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { shortNameOf, staffNames } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { BooksService } from '../books/books.service';
import { CatalogService, groupBy, inventoryNo, lotOf, price } from './catalog.service';
import type { BatchCountDto, CountLineDto, InventoryDto, InventoryStatus, NewInventoryDto, ResponsibleDto } from './materials.dto';

const now = sql<Date>`now()`;

interface Line {
  inventory_id: string;
  batch_id: string;
  material_id: string;
  name: string;
  lot: string;
  expiry: string | null;
  pack_price_kop: number;
  /** Сколько на складе сейчас. */
  qty: number;
  /** Сколько числилось, когда считали; null — партию ещё не посчитали. */
  expected_qty: number | null;
  counted_qty: number | null;
}

const isStale = (l: Line) => l.counted_qty !== null && l.expected_qty !== l.qty;

/** МАТ-07. Инвентаризация: черновик с подсчётом, остатки меняет только проведение. */
@Injectable()
export class InventoryService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly books: BooksService,
    private readonly catalog: CatalogService,
  ) {}

  // ---------------------------------------------------------------- чтение

  async list(trx: Trx, actor: Actor): Promise<InventoryDto[]> {
    const rows = await trx
      .selectFrom('inventory as i')
      .innerJoin('employee as e', 'e.id', 'i.responsible_id')
      .selectAll('i')
      .select(['e.last_name', 'e.first_name', 'e.middle_name'])
      .where('i.clinic_id', '=', actor.clinicId)
      .orderBy('i.seq', 'desc')
      .execute();
    const byInventory = groupBy(await this.lines(trx, actor.clinicId), (l) => l.inventory_id);
    const names = await staffNames(trx, rows.flatMap((i) => [i.created_by, i.decided_by]));
    return rows.map((i) => {
      const decided = i.decided_at && { at: i.decided_at.toISOString(), by: names.get(i.decided_by!) ?? '' };
      const lines = byInventory.get(i.id) ?? [];
      return {
        id: i.id,
        number: inventoryNo(i.seq),
        date: i.date,
        warehouseId: i.warehouse_id,
        status: i.status as InventoryStatus,
        responsible: shortNameOf(i),
        comment: i.comment ?? undefined,
        lines: i.status === 'draft' ? draftLines(actor, lines) : lines.map((l) => ({ ...countLine(actor, l), expectedQty: l.expected_qty! })),
        createdBy: names.get(i.created_by) ?? '',
        createdAt: i.created_at.toISOString(),
        applied: decided && i.status === 'applied' ? decided : undefined,
        cancelled: decided && i.status === 'cancelled' ? { ...decided, reason: i.reason! } : undefined,
      };
    });
  }

  /** Кого можно назначить ответственным: работающие ассистенты и управляющие. */
  async responsibles(trx: Trx, actor: Actor): Promise<ResponsibleDto[]> {
    const rows = await trx
      .selectFrom('employee')
      .select(['id', 'last_name', 'first_name', 'middle_name'])
      .where('clinic_id', '=', actor.clinicId)
      .where('position', 'in', ['assistant', 'manager'])
      .where('fired_at', 'is', null)
      .where('deleted_at', 'is', null)
      .orderBy('last_name')
      .orderBy('first_name')
      .execute();
    return rows.map((e) => ({ id: e.id, name: shortNameOf(e) }));
  }

  // -------------------------------------------------------------- изменения

  async create(actor: Actor, key: string, input: NewInventoryDto): Promise<{ id: string }> {
    return this.db.transaction().execute(async (trx) => {
      const { today } = await this.books.lock(trx, actor);
      if (await this.books.isRepeat(trx, actor, 'inventory', key, input)) {
        return trx.selectFrom('inventory').select('id').where('clinic_id', '=', actor.clinicId).where('idempotency_key', '=', key).executeTakeFirstOrThrow();
      }
      const w = await this.catalog.warehouse(trx, actor, input.warehouseId);
      if (!(await this.responsibles(trx, actor)).some((r) => r.id === input.responsibleId)) throw invalid('Выберите ответственного.');
      const open = await trx.selectFrom('inventory').select('seq').where('warehouse_id', '=', w.id).where('status', '=', 'draft').executeTakeFirst();
      if (open) throw new ApiException('INVALID_STATUS', `По складу «${w.name}» уже открыта ${inventoryNo(open.seq)}: проведите или отмените её.`);
      const stock = await trx.selectFrom('stock_batch').select('id').where('warehouse_id', '=', w.id).where('qty', '>', 0).limit(1).executeTakeFirst();
      if (!stock) throw invalid('На складе нет остатков: пересчитывать нечего.');

      const seq = await this.books.nextSeq(trx, actor, 'inventory');
      const created = await trx
        .insertInto('inventory')
        .values({ clinic_id: actor.clinicId, seq, date: today, warehouse_id: w.id, status: 'draft', responsible_id: input.responsibleId, comment: input.comment, idempotency_key: key, fingerprint: JSON.stringify(input), created_by: actor.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.log(trx, actor, 'create', created.id, `инвентаризация ${inventoryNo(seq)}, склад «${w.name}»`);
      return created;
    });
  }

  /** Приходят только изменённые партии: двое считают один склад и не затирают друг друга. */
  async saveCounts(actor: Actor, id: string, counts: BatchCountDto[]): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const { seq } = await this.draft(trx, actor, id);
      const lines = new Map((await this.lines(trx, actor.clinicId, id)).map((l) => [l.batch_id, l]));
      const corrected: string[] = [];
      for (const { batchId, countedQty } of counts) {
        const l = lines.get(batchId);
        if (!l) throw notFound('Этой партии на складе уже нет.');
        if (l.counted_qty !== null && !isStale(l) && l.counted_qty !== countedQty) corrected.push(`${l.name}: ${l.counted_qty} → ${countedQty ?? 'стёрто'}`);
        if (countedQty === null) await trx.deleteFrom('inventory_line').where('inventory_id', '=', id).where('batch_id', '=', batchId).execute();
        else {
          await trx
            .insertInto('inventory_line')
            .values({ inventory_id: id, batch_id: batchId, expected_qty: l.qty, counted_qty: countedQty })
            .onConflict((c) => c.columns(['inventory_id', 'batch_id']).doUpdateSet({ expected_qty: l.qty, counted_qty: countedQty }))
            .execute();
        }
      }
      // Подсчёт никто не проверяет, поэтому исправленная цифра остаётся в журнале.
      if (corrected.length > 0) await this.log(trx, actor, 'update', id, `инвентаризация ${inventoryNo(seq)}, подсчёт исправлен. ${corrected.join('; ')}`);
    });
  }

  async apply(actor: Actor, id: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const { seq } = await this.draft(trx, actor, id);
      const lines = await this.lines(trx, actor.clinicId, id);
      const stale = lines.filter(isStale);
      if (stale.length > 0) throw new ApiException('STOCK_CHANGED', `После подсчёта остатки изменились: ${[...new Set(stale.map((l) => l.name))].join(', ')}. Посчитайте эти партии заново.`);
      const left = lines.filter((l) => l.counted_qty === null);
      if (left.length > 0) throw invalid(`Не посчитано партий: ${left.length}. Первая: ${left[0]!.name}. Если партии нет, поставьте 0.`);

      const diffs = lines.filter((l) => l.counted_qty !== l.qty);
      for (const l of diffs) await trx.updateTable('stock_batch').set({ qty: l.counted_qty! }).where('id', '=', l.batch_id).execute();
      await trx.updateTable('inventory').set({ status: 'applied', posting: sql`nextval('stock_posting_seq')`, decided_by: actor.userId, decided_at: now }).where('id', '=', id).execute();
      const short = diffs.filter((l) => l.counted_qty! < l.qty).length;
      await this.log(trx, actor, 'update', id, `инвентаризация ${inventoryNo(seq)} проведена, не хватает партий: ${short}, лишнее: ${diffs.length - short}`);
    });
  }

  async cancel(actor: Actor, id: string, reason: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const { seq } = await this.draft(trx, actor, id);
      await trx.updateTable('inventory').set({ status: 'cancelled', reason, decided_by: actor.userId, decided_at: now }).where('id', '=', id).execute();
      await this.log(trx, actor, 'cancel', id, `инвентаризация ${inventoryNo(seq)} отменена: ${reason}`);
    });
  }

  // ------------------------------------------------------------- внутреннее

  private async draft(trx: Trx, actor: Actor, id: string): Promise<{ seq: number }> {
    await this.books.lock(trx, actor);
    const i = await trx.selectFrom('inventory').select(['seq', 'status']).where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
    if (!i) throw notFound('Инвентаризация не найдена.');
    if (i.status === 'applied') throw new ApiException('INVALID_STATUS', `${inventoryNo(i.seq)} уже проведена. Ошибку исправляет новая инвентаризация.`);
    if (i.status === 'cancelled') throw new ApiException('INVALID_STATUS', `${inventoryNo(i.seq)} отменена.`);
    return i;
  }

  /** Посчитанные партии, а в черновике ещё и всё, что числится на складе, но не посчитано. */
  private async lines(trx: Trx, clinicId: string, id?: string): Promise<Line[]> {
    const one = id ? sql`AND i.id = ${id}` : sql``;
    const { rows } = await sql<Line>`
      SELECT c.inventory_id, c.batch_id, l.material_id, m.name, l.lot, l.expiry, l.pack_price_kop, b.qty, c.expected_qty, c.counted_qty
        FROM (SELECT x.inventory_id, x.batch_id, x.expected_qty, x.counted_qty
                FROM inventory_line x JOIN inventory i ON i.id = x.inventory_id
               WHERE i.clinic_id = ${clinicId} ${one}
              UNION ALL
              SELECT i.id, b.id, NULL, NULL
                FROM inventory i JOIN stock_batch b ON b.warehouse_id = i.warehouse_id
               WHERE i.clinic_id = ${clinicId} AND i.status = 'draft' AND b.qty > 0 ${one}
                 AND NOT EXISTS (SELECT 1 FROM inventory_line x WHERE x.inventory_id = i.id AND x.batch_id = b.id)) c
        JOIN stock_batch b ON b.id = c.batch_id
        JOIN supply_line l ON l.id = b.supply_line_id
        JOIN material m ON m.id = l.material_id
       ORDER BY m.name, l.expiry NULLS LAST, b.id`.execute(trx);
    return rows;
  }

  private log(trx: Trx, actor: Actor, action: string, id: string, summary: string): Promise<void> {
    return this.audit.write(trx, actor, { action, entity: 'inventory', entityId: id, summary });
  }
}

const countLine = (actor: Actor, l: Line): CountLineDto => ({
  batchId: l.batch_id,
  materialId: l.material_id,
  countedQty: l.counted_qty ?? undefined,
  ...lotOf(l),
  ...price(actor, l.pack_price_kop),
});

/** Учётный остаток открываем, когда посчитано всё: сначала считают товар, а не переписывают цифру. */
function draftLines(actor: Actor, lines: Line[]): CountLineDto[] {
  const full = lines.every((l) => l.counted_qty !== null && !isStale(l));
  return lines.map((l) => ({ ...countLine(actor, l), recount: isStale(l) || undefined, expectedQty: full ? l.qty : undefined }));
}
