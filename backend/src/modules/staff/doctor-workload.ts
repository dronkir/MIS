import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Trx } from '../../db/database';
import { ShiftsService } from '../roster/shifts.service';

/**
 * Что связывает врача с расписанием и планами. Нужен для правил увольнения и смены должности (СОТ-02, СОТ-06).
 *
 * Временное место: визиты принадлежат будущему модулю. Блок «Запись» ставит вызов своего сервиса
 * вместо openVisits и добавляет в него лист ожидания.
 */
@Injectable()
export class DoctorWorkload {
  constructor(private readonly shifts: ShiftsService) {}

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
    if (await this.shifts.isScheduledDoctor(trx, doctorId)) return true;
    const { found } = await trx
      .selectNoFrom((eb) =>
        eb
          .or([
            eb.exists(eb.selectFrom('appointment').select('id').where('doctor_id', '=', doctorId)),
            eb.exists(eb.selectFrom('treatment_plan').select('id').where('doctor_id', '=', doctorId)),
          ])
          .as('found'),
      )
      .executeTakeFirstOrThrow();
    return Boolean(found);
  }
}
