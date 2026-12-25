import { Injectable } from '@nestjs/common';
import type { Db } from '../../db/database';
import { type UpcomingVisit, VisitsReader } from '../schedule/visits.reader';
import { ShiftsService } from './shifts.service';

/** ГРФ-09: предстоящие визиты, у которых врача нет в смене. */
@Injectable()
export class RosterVisits {
  constructor(
    private readonly visits: VisitsReader,
    private readonly shifts: ShiftsService,
  ) {}

  async stranded(db: Db, clinicId: string, month: string): Promise<UpcomingVisit[]> {
    const visits = await this.visits.upcoming(db, clinicId, month);
    if (visits.length === 0) return [];
    const [y, m] = month.split('-').map(Number) as [number, number];
    const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const shifts = (await this.shifts.list(clinicId, `${month}-01`, last, db)).map((s) => ({ ...s, start: new Date(s.start), end: new Date(s.end) }));
    return visits.filter((v) => !shifts.some((s) => s.doctorId === v.doctorId && s.roomId === v.roomId && s.start <= v.start && v.end <= s.end));
  }
}
