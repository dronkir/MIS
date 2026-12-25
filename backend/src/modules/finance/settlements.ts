import { Injectable, Module } from '@nestjs/common';
import { sql } from 'kysely';
import type { Db, Trx } from '../../db/database';
import type { Actor } from '../auth/actor';

export interface Settled {
  paidKop: number;
  /** Закрыто зачётом предоплаты. */
  offsetKop: number;
}

export interface Prepayment {
  operationId: string;
  supplierId: string;
  leftKop: number;
}

/** Расчёты с поставщиками. Отдельный модуль, чтобы «Материалы» проверяли оплату и не зависели от «Финансов». */
@Injectable()
export class SettlementsService {
  async bySupply(db: Db | Trx, clinicId: string, supplyId?: string): Promise<Map<string, Settled>> {
    const { rows } = await sql<{ supply_id: string; paid: number; offset: number }>`
      SELECT supply_id, sum(paid)::bigint AS paid, sum(off)::bigint AS offset
        FROM (SELECT o.supply_id, o.amount_kop AS paid, 0 AS off FROM fin_operation o
               WHERE o.clinic_id = ${clinicId} AND o.supply_id IS NOT NULL AND o.cancelled_at IS NULL
              UNION ALL
              SELECT x.supply_id, 0, x.amount_kop FROM prepayment_offset x JOIN supply s ON s.id = x.supply_id
               WHERE s.clinic_id = ${clinicId} AND x.released_at IS NULL) t
       WHERE ${supplyId ?? null}::uuid IS NULL OR supply_id = ${supplyId ?? null}::uuid
       GROUP BY supply_id`.execute(db);
    return new Map(rows.map((r) => [r.supply_id, { paidKop: r.paid, offsetKop: r.offset }]));
  }

  async isPaid(trx: Trx, actor: Actor, supplyId: string): Promise<boolean> {
    return ((await this.bySupply(trx, actor.clinicId, supplyId)).get(supplyId)?.paidKop ?? 0) > 0;
  }

  /** Незачтённые предоплаты, старые первыми. */
  async prepayments(db: Db | Trx, clinicId: string): Promise<Prepayment[]> {
    const left = sql<number>`(o.amount_kop - (SELECT coalesce(sum(x.amount_kop), 0) FROM prepayment_offset x WHERE x.operation_id = o.id AND x.released_at IS NULL))::bigint`;
    return db
      .selectFrom('fin_operation as o')
      .select(['o.id as operationId', sql<string>`o.supplier_id`.as('supplierId'), left.as('leftKop')])
      .where('o.clinic_id', '=', clinicId)
      .where('o.supplier_id', 'is not', null)
      .where('o.supply_id', 'is', null)
      .where('o.cancelled_at', 'is', null)
      .where(left, '>', 0)
      .orderBy('o.date')
      .orderBy('o.seq')
      .execute();
  }

  /** ФИН-07: сумма поставки или сама предоплата изменилась, зачёт делается заново. */
  async release(trx: Trx, actor: Actor, by: { supplyId: string } | { operationId: string }): Promise<void> {
    await trx
      .updateTable('prepayment_offset')
      .set({ released_at: sql<Date>`now()`, released_by: actor.userId })
      .where('released_at', 'is', null)
      .where('supplyId' in by ? 'supply_id' : 'operation_id', '=', 'supplyId' in by ? by.supplyId : by.operationId)
      .execute();
  }
}

@Module({ providers: [SettlementsService], exports: [SettlementsService] })
export class SettlementsModule {}
