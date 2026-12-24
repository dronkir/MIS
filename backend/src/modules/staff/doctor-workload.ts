import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Trx } from '../../db/database';

/**
 * Что связывает врача с расписанием и планами. Нужен для правил увольнения и смены должности (СОТ-02, СОТ-06).
 *
 * Временное место: таблицы принадлежат будущим модулям. Блок «График» переносит сюда вызов своего
 * сервиса вместо endShifts, блок «Запись» — вместо openWork и добавляет в него лист ожидания.
 */
@Injectable()
export class DoctorWorkload {
  async openVisits(trx: Trx, doctorId: string): Promise<number> {
    const { n } = await trx
      .selectFrom('appointment')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('doctor_id', '=', doctorId)
      .where((eb) =>
        eb.or([
          eb('status', 'in', ['arrived', 'in_chair']),
          eb.and([eb('status', 'in', ['booked', 'confirmed']), sql<boolean>`upper(period) > now()`]),
        ]),
      )
      .executeTakeFirstOrThrow();
    return n;
  }

  /** Были ли у врача визиты, планы или смены: тогда он остаётся врачом в истории. */
  async hasHistory(trx: Trx, doctorId: string): Promise<boolean> {
    const { found } = await trx
      .selectNoFrom((eb) =>
        eb
          .or([
            eb.exists(eb.selectFrom('appointment').select('id').where('doctor_id', '=', doctorId)),
            eb.exists(eb.selectFrom('treatment_plan').select('id').where('doctor_id', '=', doctorId)),
            eb.exists(eb.selectFrom('doctor_shift').select('id').where('employee_id', '=', doctorId).where('deleted_at', 'is', null)),
          ])
          .as('found'),
      )
      .executeTakeFirstOrThrow();
    return Boolean(found);
  }

  /** Снимает смены с этой минуты: будущие удаляются логически, идущая заканчивается сейчас. */
  async endShifts(trx: Trx, employeeId: string): Promise<void> {
    await trx
      .updateTable('doctor_shift')
      .set({ deleted_at: sql<Date>`now()` })
      .where('employee_id', '=', employeeId)
      .where('deleted_at', 'is', null)
      .where(sql<boolean>`lower(period) >= now()`)
      .execute();
    await trx
      .updateTable('doctor_shift')
      .set({ period: sql<string>`tstzrange(lower(period), now())` })
      .where('employee_id', '=', employeeId)
      .where('deleted_at', 'is', null)
      .where(sql<boolean>`period @> now()`)
      .execute();
  }
}
