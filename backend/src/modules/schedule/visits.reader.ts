import { Injectable, Module } from '@nestjs/common';
import { sql } from 'kysely';
import type { Db, Trx } from '../../db/database';

export interface UpcomingVisit {
  id: string;
  patientId: string;
  doctorId: string;
  roomId: string;
  start: Date;
  end: Date;
}

export interface VisitMove {
  id: number;
  at: Date;
  from: Date;
  to: Date;
  reason: string;
  by: string | null;
}

/**
 * Сведения о визитах для «Сотрудников», «Графика» и «Пациентов». Отдельно от ScheduleModule:
 * запись сама зависит от этих блоков, а этот модуль — ни от кого.
 */
@Injectable()
export class VisitsReader {
  /** Что ещё числится за врачом: предстоящие визиты и пациенты, которые ждут именно его (СОТ-06). */
  async openWork(trx: Trx, doctorId: string): Promise<{ visits: number; waiting: number }> {
    const { visits } = await trx
      .selectFrom('appointment')
      .select((eb) => eb.fn.countAll<number>().as('visits'))
      .where('doctor_id', '=', doctorId)
      .where((eb) => eb.or([eb('status', 'in', ['arrived', 'in_chair']), eb.and([eb('status', 'in', ['booked', 'confirmed']), sql<boolean>`upper(period) > now()`])]))
      .executeTakeFirstOrThrow();
    const { waiting } = await trx
      .selectFrom('waitlist_entry')
      .select((eb) => eb.fn.countAll<number>().as('waiting'))
      .where('doctor_id', '=', doctorId)
      .where('status', '=', 'waiting')
      .executeTakeFirstOrThrow();
    return { visits, waiting };
  }

  async hasVisits(trx: Trx, doctorId: string): Promise<boolean> {
    return Boolean(await trx.selectFrom('appointment').select('id').where('doctor_id', '=', doctorId).limit(1).executeTakeFirst());
  }

  /** Визиты месяца (YYYY-MM, время клиники), которые ещё впереди, по времени начала. */
  async upcoming(db: Db, clinicId: string, month: string): Promise<UpcomingVisit[]> {
    return db
      .selectFrom('appointment as a')
      .innerJoin('clinic as c', 'c.id', 'a.clinic_id')
      .select(['a.id', 'a.patient_id as patientId', 'a.doctor_id as doctorId', 'a.room_id as roomId', sql<Date>`lower(a.period)`.as('start'), sql<Date>`upper(a.period)`.as('end')])
      .where('a.clinic_id', '=', clinicId)
      .where('a.status', 'in', ['booked', 'confirmed'])
      .where(sql<boolean>`lower(a.period) > now()`)
      .where(sql<string>`to_char(lower(a.period) AT TIME ZONE c.timezone, 'YYYY-MM')`, '=', month)
      .orderBy(sql`lower(a.period)`)
      .execute();
  }

  /** РАС-06: переносы визитов по порядку. by — сотрудник (app_user), который перенёс. */
  async moves(db: Db, where: { patientId: string } | { appointmentIds: string[] }): Promise<(VisitMove & { appointmentId: string })[]> {
    if ('appointmentIds' in where && where.appointmentIds.length === 0) return [];
    return db
      .selectFrom('appointment_history as h')
      .innerJoin('appointment as a', 'a.id', 'h.appointment_id')
      .innerJoin('cancel_reason as r', 'r.id', 'h.cancel_reason_id')
      .select(['h.id', 'h.appointment_id as appointmentId', 'h.changed_at as at', 'h.changed_by as by', 'r.name as reason'])
      .select([sql<Date>`lower(h.old_period)`.as('from'), sql<Date>`lower(h.new_period)`.as('to')])
      .where('h.action', '=', 'move')
      .$if('patientId' in where, (q) => q.where('a.patient_id', '=', (where as { patientId: string }).patientId))
      .$if('appointmentIds' in where, (q) => q.where('h.appointment_id', 'in', (where as { appointmentIds: string[] }).appointmentIds))
      .orderBy('h.id')
      .execute();
  }
}

@Module({ providers: [VisitsReader], exports: [VisitsReader] })
export class VisitsModule {}
