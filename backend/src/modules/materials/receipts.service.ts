import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { invalid, notFound } from '../../common/errors';
import { staffNames } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { BooksService } from '../books/books.service';
import { groupBy, lotOf, price, receiptNo } from './catalog.service';
import type { CheckPricesDto, StockReceiptDto } from './materials.dto';

/** Оприходования (МАТ-07). Создаёт их инвентаризация, здесь — чтение и проверка цен новых партий. */
@Injectable()
export class ReceiptsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly books: BooksService,
  ) {}

  async list(trx: Trx, actor: Actor): Promise<StockReceiptDto[]> {
    const rows = await trx.selectFrom('stock_receipt').selectAll().where('clinic_id', '=', actor.clinicId).orderBy('seq', 'desc').execute();
    const lines = await trx.selectFrom('stock_receipt_line as l').innerJoin('stock_receipt as r', 'r.id', 'l.receipt_id').selectAll('l').where('r.clinic_id', '=', actor.clinicId).orderBy('l.position').execute();
    const byReceipt = groupBy(lines, (l) => l.receipt_id);
    const names = await staffNames(trx, rows.map((r) => r.created_by));
    return rows.map((r) => ({
      id: r.id,
      number: receiptNo(r.seq),
      date: r.date,
      warehouseId: r.warehouse_id,
      inventoryId: r.inventory_id,
      lines: (byReceipt.get(r.id) ?? []).map((l) => ({ id: l.id, batchId: l.batch_id ?? undefined, materialId: l.material_id, qty: l.qty, ...lotOf(l), ...price(actor, l.pack_price_kop) })),
      createdBy: names.get(r.created_by) ?? '',
      createdAt: r.created_at.toISOString(),
      pricesCheckedAt: r.prices_checked_at?.toISOString(),
    }));
  }

  /** Цену в справочнике не трогаем: там цена последней поставки, а это оценка находки. */
  async checkPrices(actor: Actor, id: string, { prices }: CheckPricesDto): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await this.books.lock(trx, actor);
      const r = await trx.selectFrom('stock_receipt').select('seq').where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
      if (!r) throw notFound('Оприходование не найдено.');
      const lines = await trx.selectFrom('stock_receipt_line as l').innerJoin('material as m', 'm.id', 'l.material_id').select(['l.id', 'm.name']).where('l.receipt_id', '=', id).where('l.batch_id', 'is', null).orderBy('l.position').execute();
      const priceOf = new Map(prices.map((p) => [p.lineId, p.packPriceKop]));
      const missing = lines.find((l) => !priceOf.has(l.id));
      if (missing) throw invalid(`${missing.name}: укажите цену упаковки.`);
      for (const l of lines) await trx.updateTable('stock_receipt_line').set({ pack_price_kop: priceOf.get(l.id)! }).where('id', '=', l.id).execute();
      await trx.updateTable('stock_receipt').set({ prices_checked_at: sql<Date>`now()`, prices_checked_by: actor.userId }).where('id', '=', id).execute();
      await this.audit.write(trx, actor, { action: 'update', entity: 'stock_receipt', entityId: id, summary: `оприходование ${receiptNo(r.seq)}: цены проверены` });
    });
  }
}
