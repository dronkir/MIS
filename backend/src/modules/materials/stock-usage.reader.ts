import { Injectable, Module } from '@nestjs/common';
import { sql } from 'kysely';
import type { Db, Trx } from '../../db/database';

export interface StockUsage {
  materialId: string;
  name: string;
  category: string;
  unit: string;
  /** Причина списания или «Инвентаризация» для документов, которые она создала. */
  reason: string;
  /** Минус — при подсчёте нашлись излишки. */
  qty: number;
  /** По цене партии. Без права materials.cost.view наружу не отдавать. */
  costKop: number;
}

export const COUNT_DIFF = 'Инвентаризация';

/** Расход материалов за период для «Отчётов»: списания и оприходования. Права проверяет отчёт. */
@Injectable()
export class StockUsageReader {
  async usage(db: Db | Trx, clinicId: string, from: string, to: string): Promise<StockUsage[]> {
    const { rows } = await sql<StockUsage>`
      SELECT m.id AS "materialId", m.name, m.category, m.unit, u.reason, sum(u.qty)::bigint AS qty,
             round(sum(u.qty * u.pack_price_kop / m.pack_size::numeric))::bigint AS "costKop"
        FROM (SELECT l.material_id, l.pack_price_kop, CASE WHEN d.inventory_id IS NULL THEN d.reason ELSE ${COUNT_DIFF}::text END AS reason, x.qty
                FROM stock_move_lot x JOIN stock_move d ON d.id = x.move_id JOIN stock_batch b ON b.id = x.batch_id JOIN stock_lot l ON l.id = b.lot_id
               WHERE d.clinic_id = ${clinicId} AND d.kind = 'writeoff' AND d.cancelled_at IS NULL AND d.date BETWEEN ${from}::date AND ${to}::date
              UNION ALL
              SELECT x.material_id, x.pack_price_kop, ${COUNT_DIFF}::text, -x.qty FROM stock_receipt_line x JOIN stock_receipt d ON d.id = x.receipt_id
               WHERE d.clinic_id = ${clinicId} AND d.date BETWEEN ${from}::date AND ${to}::date) u
        JOIN material m ON m.id = u.material_id
       GROUP BY m.id, u.reason
       ORDER BY m.name, u.reason`.execute(db);
    return rows;
  }
}

@Module({ providers: [StockUsageReader], exports: [StockUsageReader] })
export class StockUsageModule {}
