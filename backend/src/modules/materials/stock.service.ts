import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { BooksService, denied } from '../books/books.service';
import { CatalogService, moveNo, seesCost } from './catalog.service';
import { type NewStockMoveDto, WRITEOFF_EXPIRED, WRITEOFF_REASONS, WRITEOFF_USED } from './materials.dto';

const now = sql<Date>`now()`;

interface Lot {
  id: string;
  supplyLineId: string | null;
  receiptLineId: string | null;
  materialId: string;
  name: string;
  expiry: string | null;
  qty: number;
}

/** Перемещения и списания (МАТ-04…06). Документ проводится целиком или никак. */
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
        const target = to && (await this.put(trx, lot, to.id, qty));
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
      if (m.inventory_id) throw new ApiException('ALREADY_COUNTED', 'Списание создано инвентаризацией, отдельно его не отменяют. Ошибку исправляет новая инвентаризация.');
      if (m.cancelled_at) throw new ApiException('INVALID_STATUS', 'Документ уже отменён.');
      // Ассистент исправляет свою свежую ошибку, остальное — управляющая: иначе недостачу можно спрятать задним числом.
      if (!seesCost(actor) && (m.created_by !== actor.userId || m.date !== today)) throw denied('Ассистент отменяет только свои документы за сегодня. Остальные отменяет управляющая.');
      await this.catalog.assertNotCounted(trx, m.posting, [m.from_id, m.to_id]);
      const lots = await trx
        .selectFrom('stock_move_lot as x')
        .innerJoin('stock_batch as b', 'b.id', 'x.batch_id')
        .innerJoin('stock_lot as l', 'l.id', 'b.lot_id')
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

  // ------------------------------------------------------------- внутреннее

  /** Партии склада с остатком. Первой идёт та, что раньше истекает; без срока — последними. */
  private async lots(trx: Trx, warehouseId: string): Promise<Lot[]> {
    return trx
      .selectFrom('stock_batch as b')
      .innerJoin('stock_lot as l', 'l.id', 'b.lot_id')
      .innerJoin('material as m', 'm.id', 'l.material_id')
      .select(['b.id', 'b.supply_line_id as supplyLineId', 'b.receipt_line_id as receiptLineId', 'l.material_id as materialId', 'm.name', 'l.expiry', 'b.qty'])
      .where('b.warehouse_id', '=', warehouseId)
      .where('b.qty', '>', 0)
      .orderBy(sql`l.expiry NULLS LAST`)
      .orderBy('l.posting')
      .orderBy('l.position')
      .execute();
  }

  /** false — в партии столько нет. */
  private async change(trx: Trx, batchId: string, delta: number): Promise<boolean> {
    const done = await trx.updateTable('stock_batch').set({ qty: sql`qty + ${delta}` }).where('id', '=', batchId).where(sql<boolean>`qty + ${delta} >= 0`).returning('id').executeTakeFirst();
    return done !== undefined;
  }

  private async put(trx: Trx, lot: Lot, warehouseId: string, qty: number): Promise<string> {
    const { id } = await trx
      .insertInto('stock_batch')
      .values({ supply_line_id: lot.supplyLineId, receipt_line_id: lot.receiptLineId, warehouse_id: warehouseId, qty })
      .onConflict((c) => c.columns(['lot_id', 'warehouse_id']).doUpdateSet({ qty: sql`stock_batch.qty + excluded.qty` }))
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
