import { Injectable, Module } from '@nestjs/common';
import { sql } from 'kysely';
import type { Db, Trx } from '../../db/database';

export interface DayTakings {
  /** День клиники, YYYY-MM-DD. */
  date: string;
  /** Касса, в смене которой прошли наличные. null — карты и СБП: они идут на общий счёт «в пути». */
  registerId: string | null;
  /** За вычетом возвратов, поэтому может быть отрицательной. */
  amountKop: number;
  /** Сколько оплат и возвратов вошло. */
  operations: number;
  lastAt: Date;
}

/** Деньги пациентов по дням для «Финансов» и «Отчётов». Зачёт аванса не входит: деньги пришли раньше. */
@Injectable()
export class TakingsReader {
  async daily(db: Db | Trx, clinicId: string, from: string): Promise<DayTakings[]> {
    const day = sql<string>`(p.created_at AT TIME ZONE c.timezone)::date`;
    const register = sql<string | null>`CASE t.method WHEN 'cash' THEN s.register_id END`;
    return db
      .selectFrom('payment as p')
      .innerJoin('payment_tender as t', 't.payment_id', 'p.id')
      .innerJoin('clinic as c', 'c.id', 'p.clinic_id')
      .leftJoin('cash_shift as s', 's.id', 'p.cash_shift_id')
      .select([
        day.as('date'),
        register.as('registerId'),
        sql<number>`sum(CASE p.kind WHEN 'refund' THEN -t.amount_kop ELSE t.amount_kop END)::bigint`.as('amountKop'),
        sql<number>`count(DISTINCT p.id)`.as('operations'),
        sql<Date>`max(p.created_at)`.as('lastAt'),
      ])
      .where('p.clinic_id', '=', clinicId)
      .where('t.method', '<>', 'advance')
      .where(sql<boolean>`p.created_at >= ${from}::date::timestamp AT TIME ZONE c.timezone`)
      .groupBy([sql`1`, sql`2`])
      .execute();
  }
}

@Module({ providers: [TakingsReader], exports: [TakingsReader] })
export class TakingsModule {}
