import { Injectable, Module } from '@nestjs/common';
import { sql } from 'kysely';
import { type Db, InjectDb, type Trx } from '../../db/database';
import type { Actor } from '../auth/actor';
import { DISMISS_REASON, type RosterCell, sameCell } from './roster.cells';
import { firstDay, RosterStore } from './roster.store';

export interface DoctorShift {
  doctorId: string;
  roomId: string;
  start: string;
  end: string;
}

/**
 * Смены для других блоков: «Сотрудники» снимают их при увольнении, «Запись» по ним открывает время.
 * Врач стоит в смене только в утверждённом месяце (ГРФ-07).
 */
@Injectable()
export class ShiftsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly store: RosterStore,
  ) {}

  /** До конца транзакции график не изменится. Берите до блокировок визита и пациента: порядок у всех один. */
  hold(trx: Trx, clinicId: string): Promise<void> {
    return this.store.lockShared(trx, clinicId);
  }

  /** Смены врачей за дни с from по to включительно (YYYY-MM-DD, время клиники), по времени начала. */
  async list(clinicId: string, from: string, to: string, db: Db = this.db): Promise<DoctorShift[]> {
    const rows = await db
      .selectFrom('doctor_shift as s')
      .innerJoin('clinic as c', 'c.id', 's.clinic_id')
      .innerJoin('room as r', 'r.id', 's.room_id')
      .select(['s.employee_id', 's.room_id', sql<Date>`lower(s.period)`.as('start'), sql<Date>`upper(s.period)`.as('end')])
      .where('s.clinic_id', '=', clinicId)
      .where('s.deleted_at', 'is', null)
      .where(sql<boolean>`s.period && tstzrange(${from}::date::timestamp AT TIME ZONE c.timezone, (${to}::date + 1)::timestamp AT TIME ZONE c.timezone)`)
      .orderBy(sql`lower(s.period)`)
      .orderBy('r.sort_order')
      .execute();
    return rows.map((s) => ({ doctorId: s.employee_id, roomId: s.room_id, start: s.start.toISOString(), end: s.end.toISOString() }));
  }

  /**
   * Врач, чья смена в кабинете целиком накрывает время визита; null — записать нельзя.
   * До конца транзакции график не изменится, поэтому визит не останется без врача из-за гонки.
   */
  async doctorInRoom(trx: Trx, clinicId: string, roomId: string, start: string, end: string): Promise<string | null> {
    await this.store.lockShared(trx, clinicId);
    const shift = await trx
      .selectFrom('doctor_shift')
      .select('employee_id')
      .where('clinic_id', '=', clinicId)
      .where('room_id', '=', roomId)
      .where('deleted_at', 'is', null)
      .where(sql<boolean>`period @> tstzrange(${start}, ${end})`)
      .executeTakeFirst();
    return shift?.employee_id ?? null;
  }

  /** Увольнение: пока график закрыт, к врачу нельзя ни записать, ни внести в лист ожидания. */
  freeze(trx: Trx, clinicId: string): Promise<void> {
    return this.store.lock(trx, clinicId);
  }

  /** Стоит ли человек врачом в каком-либо графике, включая черновик: тогда он остаётся врачом в истории. */
  async isScheduledDoctor(trx: Trx, employeeId: string): Promise<boolean> {
    return Boolean(await trx.selectFrom('roster_entry').select('id').where('employee_id', '=', employeeId).where('position', '=', 'doctor').limit(1).executeTakeFirst());
  }

  /**
   * ГРФ-10: прошедшие смены остаются, идущая заканчивается сейчас, будущие снимаются.
   * В табеле это изменения с причиной «Увольнение».
   */
  async end(trx: Trx, actor: Actor, employeeId: string): Promise<void> {
    const { clinicId } = actor;
    await this.store.lock(trx, clinicId);
    const { today, minute } = await this.store.clock(trx, clinicId);
    const months = await trx
      .selectFrom('roster_month')
      .select(sql<string>`to_char(month, 'YYYY-MM')`.as('month'))
      .select('status')
      .where('clinic_id', '=', clinicId)
      .where('month', '>=', firstDay(today.slice(0, 7)))
      .execute();
    for (const { month, status } of months) {
      const days = (await this.store.days(trx, clinicId, month, 'current', employeeId)).get(employeeId) ?? {};
      const changes = Object.entries(days)
        .filter(([date]) => date >= today)
        .map(([date, before]) => ({ date, before, after: date === today ? cutAt(before, minute) : null }))
        .filter((c) => !sameCell(c.before, c.after));
      if (changes.length === 0) continue;
      await this.store.touch(trx, clinicId, month);
      await this.store.put(trx, clinicId, month, employeeId, new Map(changes.map((c) => [c.date, c.after])));
      if (status !== 'approved') continue;
      await this.store.correct(trx, actor, month, employeeId, changes, DISMISS_REASON);
      await this.store.publish(trx, clinicId, month, { employeeId, dates: changes.map((c) => c.date) });
    }
  }
}

/** Отсутствие в день увольнения остаётся как есть. */
function cutAt(cell: RosterCell, minute: number): RosterCell | null {
  if (cell.kind !== 'work') return cell;
  const shifts = cell.shifts.filter((s) => s.from < minute).map((s) => ({ ...s, to: Math.min(s.to, minute) }));
  return shifts.length > 0 ? { ...cell, shifts } : null;
}

/** Отдельно от RosterModule: графику нужны сотрудники, а сотрудникам — смены. */
@Module({ providers: [RosterStore, ShiftsService], exports: [RosterStore, ShiftsService] })
export class ShiftsModule {}
