import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { shortNameOf } from '../../common/text';
import type { Db } from '../../db/database';

export interface StrandedVisit {
  id: string;
  start: Date;
  doctorId: string;
  patientName: string;
}

/**
 * ГРФ-09: предстоящие визиты, у которых врача нет в смене.
 *
 * Временное место: appointment принадлежит блоку «Запись», patient — «Пациентам».
 * «Запись» заменяет этот класс вызовом своего сервиса.
 */
@Injectable()
export class RosterVisits {
  async stranded(db: Db, clinicId: string, month: string): Promise<StrandedVisit[]> {
    const rows = await db
      .selectFrom('appointment as a')
      .innerJoin('clinic as c', 'c.id', 'a.clinic_id')
      .innerJoin('patient as p', 'p.id', 'a.patient_id')
      .select(['a.id', 'a.doctor_id', sql<Date>`lower(a.period)`.as('start'), 'p.last_name', 'p.first_name', 'p.middle_name'])
      .where('a.clinic_id', '=', clinicId)
      .where('a.status', 'in', ['booked', 'confirmed'])
      .where(sql<boolean>`lower(a.period) > now()`)
      .where(sql<string>`to_char(lower(a.period) AT TIME ZONE c.timezone, 'YYYY-MM')`, '=', month)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('doctor_shift as s')
              .select('s.id')
              .whereRef('s.employee_id', '=', 'a.doctor_id')
              .whereRef('s.room_id', '=', 'a.room_id')
              .where('s.deleted_at', 'is', null)
              .where(sql<boolean>`s.period @> a.period`),
          ),
        ),
      )
      .orderBy(sql`lower(a.period)`)
      .execute();
    return rows.map((r) => ({ id: r.id, start: r.start, doctorId: r.doctor_id, patientName: shortNameOf(r) }));
  }
}
