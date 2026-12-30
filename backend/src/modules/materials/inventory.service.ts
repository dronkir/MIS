import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { shortNameOf, staffNames } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { BooksService } from '../books/books.service';
import { CatalogService, groupBy, inventoryNo, lotOf, moveNo, price, receiptNo } from './catalog.service';
import { type BatchCountDto, type CountLineDto, type FoundLineDto, type InventoryDto, type InventoryStatus, type NewFoundBatchDto, type NewInventoryDto, type ResponsibleDto, WRITEOFF_SHORTAGE } from './materials.dto';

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

interface Doc {
  clinic_id: string;
  date: string;
  inventory_id: string;
  created_by: string;
}

interface Found {
  id: string;
  inventory_id: string;
  material_id: string;
  name: string;
  qty: number;
  lot: string;
  expiry: string | null;
  /** У той же серии, если её уже покупали, иначе цена последней поставки материала. После проведения — из оприходования. */
  pack_price_kop: number;
}

type LotKey = { material_id: string; lot: string; expiry: string | null };
/** Одна и та же партия: серия без учёта регистра; если серии нет, различает срок. Так же считает экран (sameLot). */
const sameLot = (a: LotKey, b: LotKey) => a.material_id === b.material_id && a.lot.toLowerCase() === b.lot.toLowerCase() && (a.lot !== '' || a.expiry === b.expiry);

const isStale = (l: Line) => l.counted_qty !== null && l.expected_qty !== l.qty;

/** МАТ-07. Инвентаризация: черновик с подсчётом. Остатки меняют документы, которые создаёт проведение. */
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
      .leftJoin('stock_receipt as r', 'r.inventory_id', 'i.id')
      .leftJoin('stock_move as w', 'w.inventory_id', 'i.id')
      .selectAll('i')
      .select(['e.last_name', 'e.first_name', 'e.middle_name', 'r.id as receipt_id', 'w.id as writeoff_id'])
      .where('i.clinic_id', '=', actor.clinicId)
      .orderBy('i.seq', 'desc')
      .execute();
    const byInventory = groupBy(await this.lines(trx, actor.clinicId), (l) => l.inventory_id);
    const found = groupBy(await this.found(trx, actor.clinicId), (f) => f.inventory_id);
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
        found: (found.get(i.id) ?? []).map((f): FoundLineDto => ({ id: f.id, materialId: f.material_id, qty: f.qty, ...lotOf(f), ...price(actor, f.pack_price_kop) })),
        receiptId: i.receipt_id ?? undefined,
        writeoffId: i.writeoff_id ?? undefined,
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

  async addFound(actor: Actor, id: string, key: string, input: NewFoundBatchDto): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const { seq } = await this.draft(trx, actor, id);
      const fingerprint = JSON.stringify(input);
      const repeat = await trx.selectFrom('inventory_found').select(sql<boolean>`fingerprint = ${fingerprint}::jsonb`.as('same')).where('inventory_id', '=', id).where('idempotency_key', '=', key).executeTakeFirst();
      if (repeat?.same) return;
      if (repeat) throw new ApiException('IDEMPOTENCY_MISMATCH', 'Эта партия уже добавлена с другими данными. Обновите экран и проверьте список.');
      const m = (await this.catalog.rows(trx, actor, [input.materialId])).get(input.materialId)!;
      const f = { material_id: m.id, qty: input.qty, lot: input.lot, expiry: input.expiry ?? null };
      if (m.medicine && (!f.lot || !f.expiry)) throw invalid(`${m.name}: для лекарства обязательны серия и срок годности.`);
      if ((await this.lines(trx, actor.clinicId, id)).some((l) => sameLot(l, f))) throw new ApiException('DUPLICATE', `${m.name}: эта партия уже есть в списке подсчёта. Впишите количество в её строку.`);
      if ((await this.found(trx, actor.clinicId, id)).some((x) => sameLot(x, f))) throw new ApiException('DUPLICATE', `${m.name}: эта партия уже добавлена в найденные.`);
      await trx.insertInto('inventory_found').values({ inventory_id: id, ...f, idempotency_key: key, fingerprint }).execute();
      await this.log(trx, actor, 'update', id, `инвентаризация ${inventoryNo(seq)}, найдена партия: ${m.name}, ${f.qty}`);
    });
  }

  async removeFound(actor: Actor, id: string, foundId: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const { seq } = await this.draft(trx, actor, id);
      const f = (await this.found(trx, actor.clinicId, id)).find((x) => x.id === foundId);
      if (!f) throw notFound('Найденная партия уже убрана.');
      await trx.deleteFrom('inventory_found').where('id', '=', foundId).execute();
      await this.log(trx, actor, 'update', id, `инвентаризация ${inventoryNo(seq)}, найденная партия убрана: ${f.name}, ${f.qty}`);
    });
  }

  async apply(actor: Actor, id: string, shortageCause?: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const { seq, warehouse_id, today } = await this.draft(trx, actor, id);
      const lines = await this.lines(trx, actor.clinicId, id);
      const stale = lines.filter(isStale);
      if (stale.length > 0) throw new ApiException('STOCK_CHANGED', `После подсчёта остатки изменились: ${[...new Set(stale.map((l) => l.name))].join(', ')}. Посчитайте эти партии заново.`);
      const left = lines.filter((l) => l.counted_qty === null);
      if (left.length > 0) throw invalid(`Не посчитано партий: ${left.length}. Первая: ${left[0]!.name}. Если партии нет, поставьте 0.`);

      const found = await this.found(trx, actor.clinicId, id);
      if (lines.length + found.length === 0) throw invalid('Документ пуст: на складе ничего не числится и ничего не найдено.');
      // Пока считали, партию могли переместить сюда документом: тогда она уже не находка.
      const known = found.find((f) => lines.some((l) => sameLot(l, f)));
      if (known) throw new ApiException('STOCK_CHANGED', `${known.name}: найденная партия теперь числится на складе. Удалите её из найденных и проверьте количество в списке.`);
      const short = lines.filter((l) => l.counted_qty! < l.qty);
      const over = lines.filter((l) => l.counted_qty! > l.qty);
      if (short.length > 0 && !shortageCause) throw invalid('Есть недостача: выберите, чем она объясняется.');

      const doc = { clinic_id: actor.clinicId, date: today, inventory_id: id, created_by: actor.userId };
      await trx.updateTable('inventory').set({ status: 'applied', posting: sql`nextval('stock_posting_seq')`, decided_by: actor.userId, decided_at: now }).where('id', '=', id).execute();
      if (short.length > 0) await this.writeOff(trx, actor, { ...doc, from_id: warehouse_id, cause: shortageCause! }, short, inventoryNo(seq));
      if (over.length + found.length > 0) await this.receive(trx, actor, { ...doc, warehouse_id }, over, found, inventoryNo(seq));
      await this.log(trx, actor, 'update', id, `инвентаризация ${inventoryNo(seq)} проведена, не хватает партий: ${short.length}, лишнее: ${over.length}, найдено: ${found.length}`);
    });
  }

  /** Недостача уходит только этим документом: подсчёт сам остаток не трогает. */
  private async writeOff(trx: Trx, actor: Actor, doc: Doc & { from_id: string; cause: string }, lines: Line[], basis: string): Promise<void> {
    const seq = await this.books.nextSeq(trx, actor, 'stock_move');
    const { id } = await trx.insertInto('stock_move').values({ ...doc, seq, kind: 'writeoff', reason: WRITEOFF_SHORTAGE }).returning('id').executeTakeFirstOrThrow();
    await trx.insertInto('stock_move_lot').values(lines.map((l, position) => ({ move_id: id, batch_id: l.batch_id, position, qty: l.qty - l.counted_qty! }))).execute();
    await this.adjust(trx, lines);
    await this.audit.write(trx, actor, { action: 'create', entity: 'stock_move', entityId: id, summary: `${moveNo(seq)}: списание недостачи по ${basis}, ${doc.cause.toLowerCase()}` });
  }

  private async receive(trx: Trx, actor: Actor, doc: Doc & { warehouse_id: string }, over: Line[], found: Found[], basis: string): Promise<void> {
    const seq = await this.books.nextSeq(trx, actor, 'stock_receipt');
    // У излишка в известной партии цена уже есть: проверять нечего.
    const checked = found.length === 0 ? { prices_checked_at: now, prices_checked_by: actor.userId } : {};
    const { id } = await trx.insertInto('stock_receipt').values({ ...doc, seq, ...checked }).returning('id').executeTakeFirstOrThrow();
    const goods = (x: Line | Found) => ({ receipt_id: id, material_id: x.material_id, lot: x.lot, expiry: x.expiry, pack_price_kop: x.pack_price_kop });
    if (over.length > 0) {
      await trx.insertInto('stock_receipt_line').values(over.map((l, position) => ({ ...goods(l), position, batch_id: l.batch_id, qty: l.counted_qty! - l.qty }))).execute();
      await this.adjust(trx, over);
    }
    if (found.length > 0) {
      await trx.insertInto('stock_receipt_line').values(found.map((f, n) => ({ ...goods(f), position: over.length + n, id: f.id, qty: f.qty }))).execute();
      await trx.insertInto('stock_batch').values(found.map((f) => ({ receipt_line_id: f.id, warehouse_id: doc.warehouse_id, qty: f.qty }))).execute();
    }
    await this.audit.write(trx, actor, { action: 'create', entity: 'stock_receipt', entityId: id, summary: `${receiptNo(seq)}: оприходование по ${basis}, строк: ${over.length + found.length}` });
  }

  private async adjust(trx: Trx, lines: Line[]): Promise<void> {
    for (const l of lines) await trx.updateTable('stock_batch').set({ qty: l.counted_qty! }).where('id', '=', l.batch_id).execute();
  }

  async cancel(actor: Actor, id: string, reason: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const { seq } = await this.draft(trx, actor, id);
      await trx.updateTable('inventory').set({ status: 'cancelled', reason, decided_by: actor.userId, decided_at: now }).where('id', '=', id).execute();
      await this.log(trx, actor, 'cancel', id, `инвентаризация ${inventoryNo(seq)} отменена: ${reason}`);
    });
  }

  // ------------------------------------------------------------- внутреннее

  private async draft(trx: Trx, actor: Actor, id: string): Promise<{ seq: number; warehouse_id: string; today: string }> {
    const { today } = await this.books.lock(trx, actor);
    const i = await trx.selectFrom('inventory').select(['seq', 'status', 'warehouse_id']).where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
    if (!i) throw notFound('Инвентаризация не найдена.');
    if (i.status === 'applied') throw new ApiException('INVALID_STATUS', `${inventoryNo(i.seq)} уже проведена. Ошибку исправляет новая инвентаризация.`);
    if (i.status === 'cancelled') throw new ApiException('INVALID_STATUS', `${inventoryNo(i.seq)} отменена.`);
    return { ...i, today };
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
        JOIN stock_lot l ON l.id = b.lot_id
        JOIN material m ON m.id = l.material_id
       ORDER BY m.name, l.expiry NULLS LAST, b.id`.execute(trx);
    return rows;
  }

  private async found(trx: Trx, clinicId: string, id?: string): Promise<Found[]> {
    const one = id ? sql`AND i.id = ${id}` : sql``;
    const { rows } = await sql<Found>`
      SELECT f.id, f.inventory_id, f.material_id, m.name, f.qty, f.lot, f.expiry,
             coalesce(r.pack_price_kop,
                      (SELECT l.pack_price_kop FROM stock_lot l WHERE f.lot <> '' AND l.material_id = f.material_id AND lower(l.lot) = lower(f.lot) ORDER BY l.posting DESC LIMIT 1),
                      m.pack_price_kop) AS pack_price_kop
        FROM inventory_found f
        JOIN inventory i ON i.id = f.inventory_id
        JOIN material m ON m.id = f.material_id
        LEFT JOIN stock_receipt_line r ON r.id = f.id
       WHERE i.clinic_id = ${clinicId} ${one}
       ORDER BY f.created_at, f.id`.execute(trx);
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
