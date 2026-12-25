import { Injectable, Module } from '@nestjs/common';
import { sql } from 'kysely';
import type { Db, Trx } from '../../db/database';

export interface RenderedMoney {
  paidKop: number;
  /** Цена после скидки. */
  totalKop: number;
  discountKop: number;
  /** Остаток переведён в долг чеком. */
  credited: boolean;
}

/** Лицевой счёт пациента. Не зависит от других блоков: им пользуются и приём, и касса. */
@Injectable()
export class LedgerService {
  /** Начисление при закрытии приёма, в той же транзакции. Дважды за одну услугу не начислит БД. */
  async charge(trx: Trx, renderedIds: string[]): Promise<void> {
    if (renderedIds.length === 0) return;
    await trx
      .insertInto('ledger_entry')
      .columns(['patient_id', 'amount_kop', 'kind', 'rendered_service_id'])
      .expression((eb) => eb.selectFrom('rendered_service').select(['patient_id', sql<number>`total_kop`.as('amount'), sql<string>`'service'`.as('kind'), 'id']).where('id', 'in', renderedIds).where('total_kop', '>', 0))
      .execute();
  }

  async rendered(db: Db | Trx, renderedIds: string[]): Promise<Map<string, RenderedMoney>> {
    if (renderedIds.length === 0) return new Map();
    const rows = await db
      .selectFrom('rendered_service')
      .select(['id', 'discount_kop', 'credited_at', sql<number>`total_kop`.as('total'), sql<number>`rendered_paid(id)`.as('paid')])
      .where('id', 'in', renderedIds)
      .execute();
    return new Map(rows.map((r) => [r.id, { paidKop: r.paid, totalKop: r.total, discountKop: r.discount_kop, credited: r.credited_at !== null }]));
  }
}

@Module({ providers: [LedgerService], exports: [LedgerService] })
export class LedgerModule {}
