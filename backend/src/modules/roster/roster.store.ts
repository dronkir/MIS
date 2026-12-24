import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Db, Trx } from '../../db/database';
import type { Actor } from '../auth/actor';
import { type RosterCell, type RosterDays, toDays, toEntries } from './roster.cells';

export interface MonthState {
  status: 'draft' | 'approved';
  version: number;
  approvedAt: Date | null;
  approvedBy: string | null;
}

export interface ClinicClock {
  timezone: string;
  /** YYYY-MM-DD по времени клиники. */
  today: string;
  /** Минут от полуночи по времени клиники. */
  minute: number;
  openMin: number;
  closeMin: number;
}

export const firstDay = (month: string) => `${month}-01`;

/** Таблицы графика. Правила — в RosterService и ShiftsService. */
@Injectable()
export class RosterStore {
  /** Изменения графика клиники идут по одному: иначе увольнение разминётся с новой сменой. Держится до конца транзакции. */
  async lock(trx: Trx, clinicId: string): Promise<void> {
    await sql`SELECT pg_advisory_xact_lock(hashtext('roster'), hashtext(${clinicId}))`.execute(trx);
  }

  /** Для записи: график не изменится до конца транзакции, другим записям это не мешает. */
  async lockShared(trx: Trx, clinicId: string): Promise<void> {
    await sql`SELECT pg_advisory_xact_lock_shared(hashtext('roster'), hashtext(${clinicId}))`.execute(trx);
  }

  clock(db: Db, clinicId: string): Promise<ClinicClock> {
    const minutes = (t: ReturnType<typeof sql>) => sql<number>`(extract(hour FROM ${t}) * 60 + extract(minute FROM ${t}))::int`;
    return db
      .selectFrom('clinic')
      .select([
        'timezone',
        sql<string>`to_char(now() AT TIME ZONE timezone, 'YYYY-MM-DD')`.as('today'),
        minutes(sql`now() AT TIME ZONE timezone`).as('minute'),
        minutes(sql`work_day_start`).as('openMin'),
        minutes(sql`work_day_end`).as('closeMin'),
      ])
      .where('id', '=', clinicId)
      .executeTakeFirstOrThrow();
  }

  /** Месяц, которого ещё никто не касался, — пустой черновик. */
  async month(db: Db, clinicId: string, month: string): Promise<MonthState> {
    const m = await db.selectFrom('roster_month').selectAll().where('clinic_id', '=', clinicId).where('month', '=', firstDay(month)).executeTakeFirst();
    return m ? { status: m.status as MonthState['status'], version: m.version, approvedAt: m.approved_at, approvedBy: m.approved_by } : { status: 'draft', version: 0, approvedAt: null, approvedBy: null };
  }

  async touch(trx: Trx, clinicId: string, month: string): Promise<void> {
    await trx
      .insertInto('roster_month')
      .values({ clinic_id: clinicId, month: firstDay(month), version: 1 })
      .onConflict((c) => c.columns(['clinic_id', 'month']).doUpdateSet({ version: sql<number>`roster_month.version + 1` }))
      .execute();
  }

  /** employeeId → дни. */
  async days(db: Db, clinicId: string, month: string, layer: 'current' | 'plan', employeeId?: string): Promise<Map<string, RosterDays>> {
    const rows = await db
      .selectFrom('roster_entry')
      .select(['employee_id', 'date', 'kind', 'position', 'from_min', 'to_min', 'room_id'])
      .where('clinic_id', '=', clinicId)
      .where('month', '=', firstDay(month))
      .where('layer', '=', layer)
      .$if(Boolean(employeeId), (q) => q.where('employee_id', '=', employeeId!))
      .orderBy('date')
      .orderBy('from_min')
      .execute();
    const byEmployee = new Map<string, typeof rows>();
    for (const r of rows) {
      const list = byEmployee.get(r.employee_id);
      if (list) list.push(r);
      else byEmployee.set(r.employee_id, [r]);
    }
    return new Map([...byEmployee].map(([id, list]) => [id, toDays(list)]));
  }

  /** Заменяет дни сотрудника. Месяц к этому времени уже создан (touch). */
  async put(trx: Trx, clinicId: string, month: string, employeeId: string, cells: Map<string, RosterCell | null>): Promise<void> {
    await trx
      .deleteFrom('roster_entry')
      .where('clinic_id', '=', clinicId)
      .where('layer', '=', 'current')
      .where('employee_id', '=', employeeId)
      .where('date', 'in', [...cells.keys()])
      .execute();
    const rows = [...cells].flatMap(([date, cell]) =>
      toEntries(cell).map((e) => ({ ...e, clinic_id: clinicId, month: firstDay(month), layer: 'current', employee_id: employeeId, date })),
    );
    if (rows.length > 0) await trx.insertInto('roster_entry').values(rows).execute();
  }

  /** ГРФ-03: по записи на каждый изменённый день. */
  async correct(
    trx: Trx,
    actor: Actor,
    month: string,
    employeeId: string,
    changes: { date: string; before: RosterCell | null; after: RosterCell | null }[],
    reason: string,
    comment?: string,
  ): Promise<void> {
    await trx
      .insertInto('roster_correction')
      .values(
        changes.map((c) => ({
          clinic_id: actor.clinicId,
          month: firstDay(month),
          employee_id: employeeId,
          date: c.date,
          before: c.before && JSON.stringify(c.before),
          after: c.after && JSON.stringify(c.after),
          reason,
          comment,
          created_by: actor.employeeId,
        })),
      )
      .execute();
  }

  /** Переносит смены врачей утверждённого месяца в doctor_shift: по ним открыта запись. */
  async publish(trx: Trx, clinicId: string, month: string, only?: { employeeId: string; dates: string[] }): Promise<void> {
    const { timezone } = await trx.selectFrom('clinic').select('timezone').where('id', '=', clinicId).executeTakeFirstOrThrow();
    const localDate = sql<string>`(lower(period) AT TIME ZONE ${timezone})::date`;
    await trx
      .updateTable('doctor_shift')
      .set({ deleted_at: sql<Date>`now()` })
      .where('clinic_id', '=', clinicId)
      .where('deleted_at', 'is', null)
      .where(sql<boolean>`date_trunc('month', lower(period) AT TIME ZONE ${timezone})::date = ${firstDay(month)}::date`)
      .$if(Boolean(only), (q) => q.where('employee_id', '=', only!.employeeId).where(localDate, 'in', only!.dates))
      .execute();
    const at = (column: 'from_min' | 'to_min') => sql`(date + make_interval(mins => ${sql.ref(column)}::int)) AT TIME ZONE ${timezone}`;
    await trx
      .insertInto('doctor_shift')
      .columns(['clinic_id', 'employee_id', 'room_id', 'period'])
      .expression((eb) =>
        eb
          .selectFrom('roster_entry')
          .select(['clinic_id', 'employee_id', sql<string>`room_id`.as('room_id'), sql<string>`tstzrange(${at('from_min')}, ${at('to_min')})`.as('period')])
          .where('clinic_id', '=', clinicId)
          .where('month', '=', firstDay(month))
          .where('layer', '=', 'current')
          .where('position', '=', 'doctor')
          .$if(Boolean(only), (q) => q.where('employee_id', '=', only!.employeeId).where('date', 'in', only!.dates)),
      )
      .execute();
  }
}
