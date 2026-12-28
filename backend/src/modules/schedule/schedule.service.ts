import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { invalid } from '../../common/errors';
import { type Db, InjectDb } from '../../db/database';
import type { Actor, ClinicScope } from '../auth/actor';
import { ShiftsService } from '../roster/shifts.service';
import { StaffService } from '../staff/staff.service';
import { AppointmentReader } from './appointment.reader';
import { type Busy, freeDay } from './free-time';
import type { AppointmentViewDto, BookingInfoDto, DayGridDto, DayLoadDto, FreeDayDto, FreeDaysQueryDto, LoadQueryDto, PeriodQueryDto } from './schedule.dto';

const MAX_DAYS = 62;
export const BREAK_REASON = 'Технический перерыв, запись закрыта';

export interface ClinicDay {
  date: string;
  start: Date;
  end: Date;
  /** Технический перерыв; null — его нет. */
  breakStart: Date | null;
  breakEnd: Date | null;
}

/** Дни клиники с границами и перерывом: сутки считаются по её времени, а не по времени сервера. */
export async function clinicDays(db: Db, clinicId: string, from: string, to: string): Promise<ClinicDay[]> {
  const { rows } = await sql<ClinicDay>`
    SELECT to_char(d, 'YYYY-MM-DD') AS date,
           d AT TIME ZONE c.timezone AS start,
           (d + interval '1 day') AT TIME ZONE c.timezone AS "end",
           (d + c.break_start) AT TIME ZONE c.timezone AS "breakStart",
           (d + c.break_end) AT TIME ZONE c.timezone AS "breakEnd"
      FROM clinic c CROSS JOIN generate_series(${from}::timestamp, ${to}::timestamp, interval '1 day') AS d
     WHERE c.id = ${clinicId}
     ORDER BY d`.execute(db);
  return rows;
}

const minutes = (x: Busy) => (x.end - x.start) / 60_000;

/** Сетка, загрузка и свободное время (РАС-01, РАС-02, КЦ-02). Только чтение. */
@Injectable()
export class ScheduleService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly appointments: AppointmentReader,
    private readonly shifts: ShiftsService,
    private readonly staff: StaffService,
  ) {}

  async grid(actor: Actor, q: PeriodQueryDto): Promise<DayGridDto[]> {
    const days = await this.days(actor, q);
    const [appointments, shifts] = await Promise.all([this.appointments.between(actor, days[0]!.start, days.at(-1)!.end), this.shifts.list(actor.clinicId, q.from, q.to)]);
    const rooms = await this.db.selectFrom('room').select('id').where('clinic_id', '=', actor.clinicId).where('is_active', '=', true).orderBy('sort_order').execute();
    const onDay = (day: ClinicDay) => (x: { start: string }) => x.start >= day.start.toISOString() && x.start < day.end.toISOString();
    return days.map((day) => {
      const own = shifts.filter(onDay(day));
      return {
        date: day.date,
        appointments: appointments.filter(onDay(day)),
        shifts: own,
        // В день без смен клиника закрыта, перерыв показывать незачем.
        blocks: own.length > 0 && day.breakStart && day.breakEnd ? rooms.map((r) => ({ roomId: r.id, start: day.breakStart!.toISOString(), end: day.breakEnd!.toISOString(), reason: BREAK_REASON })) : [],
      };
    });
  }

  async doctorDay(actor: Actor, doctorId: string, date: string): Promise<AppointmentViewDto[]> {
    const [day] = await clinicDays(this.db, actor.clinicId, date, date);
    return this.appointments.between(actor, day!.start, day!.end, doctorId);
  }

  async load(actor: Actor, q: LoadQueryDto): Promise<DayLoadDto[]> {
    const days = await this.days(actor, q);
    const { shifts, visits } = await this.occupancy(actor, q, days);
    const doctors = await this.doctors(actor, q, true);
    const suits = (x: Busy) => doctors.has(x.doctorId) && (!q.roomId || x.roomId === q.roomId);
    return days.map((day) => {
      const own = visits(day).filter(suits);
      return {
        date: day.date,
        shiftMin: shifts(day).filter(suits).reduce((n, x) => n + minutes(x), 0),
        busyMin: own.reduce((n, x) => n + minutes(x), 0),
        visits: own.length,
      };
    });
  }

  async free(actor: ClinicScope, q: FreeDaysQueryDto): Promise<FreeDayDto[]> {
    const days = await this.days(actor, q);
    const { shifts, visits } = await this.occupancy(actor, q, days, q.movingId);
    const doctors = await this.doctors(actor, q, false);
    const moving = q.movingId
      ? await this.db.selectFrom('appointment').select(['room_id', sql<Date>`lower(period)`.as('start')]).where('id', '=', q.movingId).where('clinic_id', '=', actor.clinicId).executeTakeFirst()
      : undefined;
    const now = Date.now();
    return days.map((day) => {
      if (day.end.getTime() <= now) return { date: day.date, working: false, slots: [], capacity: 0 };
      const own = shifts(day).filter((s) => doctors.has(s.doctorId));
      const { breakStart, breakEnd } = day;
      const breaks = breakStart && breakEnd ? [...new Set(own.map((s) => s.roomId))].map((roomId) => ({ roomId, start: breakStart.getTime(), end: breakEnd.getTime() })) : [];
      return freeDay(day.date, q.durationMin, now, visits(day), own, breaks, moving && { roomId: moving.room_id, start: moving.start.getTime() });
    });
  }

  /** Адрес и текст, который оператор озвучивает после записи. */
  async bookingInfo(actor: Actor): Promise<BookingInfoDto> {
    const [clinic, script] = await Promise.all([
      this.db.selectFrom('clinic').select('address').where('id', '=', actor.clinicId).executeTakeFirstOrThrow(),
      this.db.selectFrom('booking_script').selectAll().orderBy('version', 'desc').limit(1).executeTakeFirstOrThrow(),
    ]);
    return { clinicAddress: clinic.address, bookingScript: { version: script.version, text: script.text, firstVisitText: script.first_visit_text } };
  }

  // ------------------------------------------------------------- внутреннее

  private async days(actor: ClinicScope, { from, to }: PeriodQueryDto): Promise<ClinicDay[]> {
    const count = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
    if (count < 1 || count > MAX_DAYS) throw invalid('Проверьте период и длительность.');
    return clinicDays(this.db, actor.clinicId, from, to);
  }

  /** Подходящие врачи. Уволенные нужны загрузке прошлых дней, но не подбору времени. */
  private async doctors(actor: ClinicScope, q: { doctorId?: string; specialty?: string }, withDismissed: boolean): Promise<Set<string>> {
    const all = await this.staff.doctors(actor);
    return new Set(all.filter((e) => (withDismissed || !e.dismissed) && (!q.doctorId || e.id === q.doctorId) && (!q.specialty || e.specialty === q.specialty)).map((e) => e.id));
  }

  /** Смены и визиты, которые держат время, по дням. */
  private async occupancy(actor: ClinicScope, { from, to }: PeriodQueryDto, days: ClinicDay[], exceptId?: string) {
    const [shifts, visits] = await Promise.all([
      this.shifts.list(actor.clinicId, from, to),
      this.db
        .selectFrom('appointment')
        .select(['doctor_id', 'room_id', sql<Date>`lower(period)`.as('start'), sql<Date>`upper(period)`.as('end')])
        .where('clinic_id', '=', actor.clinicId)
        .where('status', 'not in', ['cancelled', 'no_show'])
        .where(sql<boolean>`period && tstzrange(${days[0]!.start}, ${days.at(-1)!.end})`)
        .$if(Boolean(exceptId), (qb) => qb.where('id', '<>', exceptId!))
        .execute(),
    ]);
    const byDay = (list: Busy[]) => (day: ClinicDay) => list.filter((x) => x.start >= day.start.getTime() && x.start < day.end.getTime());
    return {
      shifts: byDay(shifts.map((s) => ({ ...s, start: Date.parse(s.start), end: Date.parse(s.end) }))),
      visits: byDay(visits.map((v) => ({ doctorId: v.doctor_id, roomId: v.room_id, start: v.start.getTime(), end: v.end.getTime() }))),
    };
  }
}
