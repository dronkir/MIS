import { Injectable } from '@nestjs/common';
import type { Trx } from '../../db/database';
import { ShiftsService } from '../roster/shifts.service';
import { VisitsReader } from '../schedule/visits.reader';

/** Что связывает врача с расписанием и планами. Нужен для правил увольнения и смены должности (СОТ-02, СОТ-06). */
@Injectable()
export class DoctorWorkload {
  constructor(
    private readonly shifts: ShiftsService,
    private readonly visits: VisitsReader,
  ) {}

  open(trx: Trx, doctorId: string): Promise<{ visits: number; waiting: number }> {
    return this.visits.openWork(trx, doctorId);
  }

  /** Были ли у врача визиты, планы или смены: тогда он остаётся врачом в истории. */
  async hasHistory(trx: Trx, doctorId: string): Promise<boolean> {
    if ((await this.shifts.isScheduledDoctor(trx, doctorId)) || (await this.visits.hasVisits(trx, doctorId))) return true;
    // Временное место: планы принадлежат блоку «План и приём».
    return Boolean(await trx.selectFrom('treatment_plan').select('id').where('doctor_id', '=', doctorId).limit(1).executeTakeFirst());
  }
}
