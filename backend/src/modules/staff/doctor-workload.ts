import { Injectable } from '@nestjs/common';
import type { Trx } from '../../db/database';
import { ShiftsService } from '../roster/shifts.service';
import { VisitsReader } from '../schedule/visits.reader';
import { PlanReader } from '../treatment/plan-reader';

/** Что связывает врача с расписанием и планами. Нужен для правил увольнения и смены должности (СОТ-02, СОТ-06). */
@Injectable()
export class DoctorWorkload {
  constructor(
    private readonly shifts: ShiftsService,
    private readonly visits: VisitsReader,
    private readonly plans: PlanReader,
  ) {}

  open(trx: Trx, doctorId: string): Promise<{ visits: number; waiting: number }> {
    return this.visits.openWork(trx, doctorId);
  }

  /** Были ли у врача визиты, планы или смены: тогда он остаётся врачом в истории. */
  async hasHistory(trx: Trx, doctorId: string): Promise<boolean> {
    return (await this.shifts.isScheduledDoctor(trx, doctorId)) || (await this.visits.hasVisits(trx, doctorId)) || (await this.plans.hasPlans(trx, doctorId));
  }
}
