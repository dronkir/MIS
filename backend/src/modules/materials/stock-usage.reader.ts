import { Injectable, Module } from '@nestjs/common';
import { sql } from 'kysely';
import type { Db, Trx } from '../../db/database';

export interface StockUsage {
  materialId: string;
  name: string;
  category: string;
  unit: string;
  /** Причина списания или «Инвентаризация» для расхождений подсчёта. */
  reason: string;
  /** Минус — при подсчёте нашлись излишки. */
  qty: number;
  /** По цене партии. Без права materials.cost.view наружу не отдавать. */
  costKop: number;
}

export const COUNT_DIFF = 'Инвентаризация';

/** Расход материалов за период для «Отчётов»: списания и расхождения инвентаризаций. Права проверяет отчёт. */
@Injectable()
export class StockUsageReader {
  async usage(db: Db | Trx, clinicId: string, from: string, to: string): Promise<StockUsage[]> {
    const { rows } = await sql<StockUsage>`
      SELECT m.id AS "materialId", m.name, m.category, m.unit, u.reason, sum(u.qty)::bigint AS qty,
             round(sum(u.qty * l.pack_price_kop / m.pack_size::numeric))::bigint AS "costKop"
        FROM (SELECT x.batch_id, d.reason, x.qty FROM stock_move_lot x JOIN stock_move d ON d.id = x.move_id
               WHERE d.clinic_id = ${clinicId} AND d.kind = 'writeoff' AND d.cancelled_at IS NULL AND d.date BETWEEN ${from}::date AND ${to}::date
              UNION ALL
              SELECT x.batch_id, ${COUNT_DIFF}::text, x.expected_qty - x.counted_qty FROM inventory_line x JOIN inventory d ON d.id = x.inventory_id
               WHERE d.clinic_id = ${clinicId} AND d.status = 'applied' AND x.expected_qty <> x.counted_qty AND d.date BETWEEN ${from}::date AND ${to}::date) u
        JOIN stock_batch b ON b.id = u.batch_id
        JOIN supply_line l ON l.id = b.supply_line_id
        JOIN material m ON m.id = l.material_id
       GROUP BY m.id, u.reason
       ORDER BY m.name, u.reason`.execute(db);
    return rows;
  }
}

@Module({ providers: [StockUsageReader], exports: [StockUsageReader] })
export class StockUsageModule {}
