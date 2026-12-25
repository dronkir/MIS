import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { BooksService, denied } from '../books/books.service';
import { CatalogService, inventoryNo, moveNo, seesCost } from './catalog.service';
import { type DecisionDto, type NewInventoryDto, type NewStockMoveDto, WRITEOFF_EXPIRED, WRITEOFF_REASONS, WRITEOFF_USED } from './materials.dto';

const now = sql<Date>`now()`;

interface Lot {
  id: string;
  supplyLineId: string;
  materialId: string;
  name: string;
  expiry: string | null;
  qty: number;
}

/** Перемещения, списания и инвентаризация (МАТ-04…07). Документ проводится целиком или никак. */
@Injectable()
export class StockService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly books: BooksService,
    private readonly catalog: CatalogService,
  ) {}

  async move(actor: Actor, key: string, input: NewStockMoveDto): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const { today } = await this.books.lock(trx, actor);
      if (await this.books.isRepeat(trx, actor, 'stock_move', key, input)) return;
      const { kind, reason } = input;
      const from = await this.catalog.warehouse(trx, actor, input.fromId);
      let to: { id: string; name: string } | undefined;
      if (kind === 'transfer') {
        if (!input.toId) throw invalid('Укажите, на какой склад перемещаете.');
        to = await this.catalog.warehouse(trx, actor, input.toId);
        if (to.id === from.id) throw invalid('Склады должны быть разными.');
      } else if (!reason || !WRITEOFF_REASONS.includes(reason)) throw invalid('Укажите причину списания.');

      const materials = await this.catalog.rows(trx, actor, input.lines.map((l) => l.materialId));
      const stock = (await this.lots(trx, from.id)).filter((lot) => fits(lot, input, today));
      const picked = input.lines.flatMap((l) => {
        let left = l.qty;
        const parts: { lot: Lot; qty: number }[] = [];
        for (const lot of stock.filter((x) => x.materialId === l.materialId)) {
          const qty = Math.min(lot.qty, left);
          if (qty > 0) parts.push({ lot, qty });
          left -= qty;
        }
        if (left > 0) throw new ApiException('INSUFFICIENT_STOCK', `${materials.get(l.materialId)!.name}: на складе «${from.name}» нет столько подходящего товара.`);
        return parts;
      });

      const seq = await this.books.nextSeq(trx, actor, 'stock_move');
      const { id } = await trx
        .insertInto('stock_move')
        .values({ clinic_id: actor.clinicId, seq, kind, date: today, from_id: from.id, to_id: to?.id, reason: to ? null : reason, idempotency_key: key, fingerprint: JSON.stringify(input), created_by: actor.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      for (const [position, { lot, qty }] of picked.entries()) {
        await this.change(trx, lot.id, -qty);
        const target = to && (await this.put(trx, lot.supplyLineId, to.id, qty));
        await trx.insertInto('stock_move_lot').values({ move_id: id, batch_id: lot.id, position, to_batch_id: target, qty }).execute();
      }
      await this.log(trx, actor, 'create', 'stock_move', id, `${moveNo(seq)}: ${to ? `перемещение ${from.name} → ${to.name}` : `списание со склада «${from.name}», ${reason}`}`);
    });
  }

  /** МАТ-06: товар возвращается в те же партии. */
  async cancelMove(actor: Actor, id: string, reason: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const { today } = await this.books.lock(trx, actor);
      const m = await trx.selectFrom('stock_move').selectAll().where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
      if (!m) throw notFound('Документ не найден.');
      if (m.cancelled_at) throw new ApiException('INVALID_STATUS', 'Документ уже отменён.');
      // Ассистент исправляет свою свежую ошибку, остальное — управляющая: иначе недостачу можно спрятать задним числом.
      if (!seesCost(actor) && (m.created_by !== actor.userId || m.date !== today)) throw denied('Ассистент отменяет только свои документы за сегодня. Остальные отменяет управляющая.');
      await this.catalog.assertNotCounted(trx, m.posting, [m.from_id, m.to_id]);
      const lots = await trx
        .selectFrom('stock_move_lot as x')
        .innerJoin('stock_batch as b', 'b.id', 'x.batch_id')
        .innerJoin('supply_line as l', 'l.id', 'b.supply_line_id')
        .innerJoin('material as m', 'm.id', 'l.material_id')
        .select(['x.batch_id', 'x.to_batch_id', 'x.qty', 'm.name'])
        .where('x.move_id', '=', id)
        .execute();
      for (const x of lots) {
        if (x.to_batch_id && !(await this.change(trx, x.to_batch_id, -x.qty))) throw new ApiException('ALREADY_USED', `${x.name}: перемещённый товар уже израсходован, отменить нельзя.`);
        await this.change(trx, x.batch_id, x.qty);
      }
      await trx.updateTable('stock_move').set({ cancelled_at: now, cancelled_by: actor.userId, cancel_reason: reason }).where('id', '=', id).execute();
      await this.log(trx, actor, 'cancel', 'stock_move', id, `${moveNo(m.seq)} отменён: ${reason}`);
    });
  }

  /** МАТ-07. Подсчёт ассистента ждёт проверки управляющей, её собственный проводится сразу. */
  async count(actor: Actor, input: NewInventoryDto): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const { today } = await this.books.lock(trx, actor);
      const w = await this.catalog.warehouse(trx, actor, input.warehouseId);
      const pending = await trx.selectFrom('inventory').select('id').where('warehouse_id', '=', w.id).where('status', '=', 'review').executeTakeFirst();
      if (pending) throw new ApiException('INVALID_STATUS', `Склад «${w.name}» уже пересчитан и ждёт проверки.`);
      const stock = await this.lots(trx, w.id);
      if (stock.length === 0) throw invalid('На складе нет остатков: пересчитывать нечего.');
      const counted = new Map(input.counts.map((c) => [c.batchId, c.countedQty]));
      const missed = stock.find((lot) => !counted.has(lot.id));
      if (missed) throw invalid(`${missed.name}: укажите, сколько на складе. Если нет, поставьте 0.`);

      const seq = await this.books.nextSeq(trx, actor, 'inventory');
      const { id } = await trx.insertInto('inventory').values({ clinic_id: actor.clinicId, seq, date: today, warehouse_id: w.id, status: 'review', created_by: actor.userId }).returning('id').executeTakeFirstOrThrow();
      await trx.insertInto('inventory_line').values(stock.map((lot, position) => ({ inventory_id: id, batch_id: lot.id, position, expected_qty: lot.qty, counted_qty: counted.get(lot.id)! }))).execute();
      const own = seesCost(actor);
      if (own) await this.apply(trx, actor, id, w.id);
      await this.log(trx, actor, 'create', 'inventory', id, `инвентаризация ${inventoryNo(seq)}, склад «${w.name}»${own ? ', проведена' : ', ждёт проверки'}`);
    });
  }

  async decideCount(actor: Actor, id: string, { approve, reason }: DecisionDto): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await this.books.lock(trx, actor);
      const i = await trx.selectFrom('inventory').select(['seq', 'status', 'warehouse_id']).where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
      if (!i) throw notFound('Инвентаризация не найдена.');
      if (i.status !== 'review') throw new ApiException('INVALID_STATUS', 'Инвентаризация уже рассмотрена.');
      if (approve) await this.apply(trx, actor, id, i.warehouse_id);
      else {
        if (!reason) throw invalid('Укажите причину.');
        await trx.updateTable('inventory').set({ status: 'rejected', reason, decided_by: actor.userId, decided_at: now }).where('id', '=', id).execute();
      }
      await this.log(trx, actor, 'update', 'inventory', id, `инвентаризация ${inventoryNo(i.seq)} ${approve ? 'проведена' : `отклонена: ${reason}`}`);
    });
  }

  // ------------------------------------------------------------- внутреннее

  /** Между подсчётом и проверкой товар могли взять: тогда подсчёт уже неверен. */
  private async apply(trx: Trx, actor: Actor, id: string, warehouseId: string): Promise<void> {
    const lines = await trx.selectFrom('inventory_line').select(['batch_id', 'expected_qty', 'counted_qty']).where('inventory_id', '=', id).execute();
    const stock = new Map((await this.lots(trx, warehouseId)).map((lot) => [lot.id, lot.qty]));
    if (stock.size !== lines.length || lines.some((l) => stock.get(l.batch_id) !== l.expected_qty)) {
      throw new ApiException('STOCK_CHANGED', 'После подсчёта остатки склада изменились. Отклоните инвентаризацию и пересчитайте склад.');
    }
    for (const l of lines) if (l.counted_qty !== l.expected_qty) await this.change(trx, l.batch_id, l.counted_qty - l.expected_qty);
    await trx.updateTable('inventory').set({ status: 'applied', posting: sql`nextval('stock_posting_seq')`, decided_by: actor.userId, decided_at: now }).where('id', '=', id).execute();
  }

  /** Партии склада с остатком. Первой идёт та, что раньше истекает; без срока — последними. */
  private async lots(trx: Trx, warehouseId: string): Promise<Lot[]> {
    return trx
      .selectFrom('stock_batch as b')
      .innerJoin('supply_line as l', 'l.id', 'b.supply_line_id')
      .innerJoin('supply as s', 's.id', 'l.supply_id')
      .innerJoin('material as m', 'm.id', 'l.material_id')
      .select(['b.id', 'b.supply_line_id as supplyLineId', 'l.material_id as materialId', 'm.name', 'l.expiry', 'b.qty'])
      .where('b.warehouse_id', '=', warehouseId)
      .where('b.qty', '>', 0)
      .orderBy(sql`l.expiry NULLS LAST`)
      .orderBy('s.posting')
      .orderBy('l.position')
      .execute();
  }

  /** false — в партии столько нет. */
  private async change(trx: Trx, batchId: string, delta: number): Promise<boolean> {
    const done = await trx.updateTable('stock_batch').set({ qty: sql`qty + ${delta}` }).where('id', '=', batchId).where(sql<boolean>`qty + ${delta} >= 0`).returning('id').executeTakeFirst();
    return done !== undefined;
  }

  private async put(trx: Trx, supplyLineId: string, warehouseId: string, qty: number): Promise<string> {
    const { id } = await trx
      .insertInto('stock_batch')
      .values({ supply_line_id: supplyLineId, warehouse_id: warehouseId, qty })
      .onConflict((c) => c.columns(['supply_line_id', 'warehouse_id']).doUpdateSet({ qty: sql`stock_batch.qty + excluded.qty` }))
      .returning('id')
      .executeTakeFirstOrThrow();
    return id;
  }

  private log(trx: Trx, actor: Actor, action: string, entity: string, id: string, summary: string): Promise<void> {
    return this.audit.write(trx, actor, { action, entity, entityId: id, summary });
  }
}

/** Просроченное можно только списать; «Истёк срок годности» — только просроченное. */
function fits(lot: Lot, { kind, reason }: NewStockMoveDto, today: string): boolean {
  const expired = lot.expiry !== null && lot.expiry < today;
  if (kind === 'writeoff' && reason === WRITEOFF_EXPIRED) return expired;
  if (kind === 'transfer' || reason === WRITEOFF_USED) return !expired;
  return true;
}
