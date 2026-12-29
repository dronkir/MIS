import { Injectable } from '@nestjs/common';
import { type RawBuilder, sql } from 'kysely';
import { staffNames } from '../../common/text';
import { type Db, InjectDb } from '../../db/database';
import { type Actor, BY_PATIENT, can } from '../auth/actor';
import { PatientReader } from '../patients/patient-reader';
import type { IdsKind } from '../patients/patients.dto';
import { DOC_LABEL } from '../patients/patients.service';
import { PricelistService } from '../pricelist/pricelist.service';
import { EncounterReader } from '../treatment/encounter-reader';
import type { AppointmentViewDto } from './schedule.dto';
import { VisitsReader } from './visits.reader';

/** Визиты для экранов: с пациентом, отметками и историей, урезанные по правам сотрудника. */
@Injectable()
export class AppointmentReader {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly patients: PatientReader,
    private readonly pricelist: PricelistService,
    private readonly visits: VisitsReader,
    private readonly encounters: EncounterReader,
  ) {}

  byIds(actor: Actor, ids: string[], db: Db = this.db): Promise<AppointmentViewDto[]> {
    return ids.length === 0 ? Promise.resolve([]) : this.find(actor, sql`a.id = ANY(${ids}::uuid[])`, db);
  }

  /** Просьбы пациентов об отмене, на которые ещё не ответили: визиты с сегодняшнего дня и дальше, без предела вперёд. */
  cancelRequests(actor: Actor): Promise<AppointmentViewDto[]> {
    return this.find(
      actor,
      sql`a.cancel_requested_at IS NOT NULL AND a.status IN ('booked', 'confirmed')
        AND lower(a.period) >= (SELECT date_trunc('day', now() AT TIME ZONE timezone) AT TIME ZONE timezone FROM clinic WHERE id = ${actor.clinicId})`,
    );
  }

  ofPatient(actor: Actor, patientId: string): Promise<AppointmentViewDto[]> {
    return this.find(actor, sql`a.patient_id = ${patientId}`);
  }

  /** Визиты, которые начинаются в этом промежутке. */
  between(actor: Actor, from: Date, to: Date, doctorId?: string): Promise<AppointmentViewDto[]> {
    const inPeriod = sql<boolean>`a.period && tstzrange(${from}, ${to}) AND lower(a.period) >= ${from}`;
    return this.find(actor, doctorId ? sql`${inPeriod} AND a.doctor_id = ${doctorId}` : inPeriod);
  }

  /** По времени начала. */
  private async find(actor: Actor, where: RawBuilder<unknown>, db: Db = this.db): Promise<AppointmentViewDto[]> {
    const rows = await db
      .selectFrom('appointment as a')
      .innerJoin('room as r', 'r.id', 'a.room_id')
      .leftJoin('lead_source as s', 's.id', 'a.source_id')
      .leftJoin('cancel_reason as c', 'c.id', 'a.cancel_reason_id')
      .selectAll('a')
      .select(['s.name as source', 'c.name as cancel_reason', sql<Date>`lower(a.period)`.as('start'), sql<Date>`upper(a.period)`.as('end')])
      .select((eb) => [
        eb.exists(eb.selectFrom('appointment_history as h').select('h.id').whereRef('h.appointment_id', '=', 'a.id').where('h.action', '=', 'create').where('h.channel', '=', 'site')).as('by_patient'),
        sql<string[]>`array(${eb.selectFrom('appointment_service as x').select('x.service_id').whereRef('x.appointment_id', '=', 'a.id').orderBy('x.position')})`.as('service_ids'),
        eb
          .not(
            eb.exists(
              eb
                .selectFrom('appointment as b')
                .select('b.id')
                .whereRef('b.patient_id', '=', 'a.patient_id')
                .where('b.status', '=', 'completed')
                .where(sql<boolean>`lower(b.period) < lower(a.period)`),
            ),
          )
          .as('first_visit'),
      ])
      .where('a.clinic_id', '=', actor.clinicId)
      .where(sql<boolean>`${where}`)
      .orderBy(sql`lower(a.period)`)
      .orderBy('r.sort_order')
      .execute();

    const moves = await this.visits.moves(db, { appointmentIds: rows.map((a) => a.id) });
    const facts = await this.encounters.facts(db, rows.map((a) => a.id));
    const patients = await this.patients.briefs(actor, [...new Set(rows.map((a) => a.patient_id))], db);
    const idsKinds = await this.pricelist.idsKinds(db, [...new Set(rows.flatMap((a) => a.service_ids))]);
    const names = await staffNames(db, [...rows.flatMap((a) => [a.created_by, a.confirmed_by, a.cancelled_by]), ...moves.map((m) => m.by)]);
    const name = (id: string | null) => (id ? names.get(id) : undefined);
    const iso = (d: Date | null) => d?.toISOString();
    const full = can(actor, 'patient.card.view');

    return rows.map((a) => {
      const p = patients.get(a.patient_id)!;
      // Оператор КЦ видит, на что пациент записан, но не что ему сделали: это уже врачебная тайна (КЦ-05).
      const hidden = !full && ['in_chair', 'completed'].includes(a.status);
      const kinds = new Set<IdsKind>(a.service_ids.flatMap((id) => idsKinds.get(id) ?? []));
      if (kinds.size === 0) kinds.add('therapy');
      const fact = facts.get(a.id);
      const own = moves.filter((m) => m.appointmentId === a.id);
      return {
        id: a.id,
        patientId: a.patient_id,
        doctorId: a.doctor_id,
        roomId: a.room_id,
        start: a.start.toISOString(),
        end: a.end.toISOString(),
        status: a.status,
        title: hidden ? 'Приём' : a.title,
        serviceIds: hidden ? [] : a.service_ids,
        source: a.source ?? undefined,
        firstVisit: Boolean(a.first_visit),
        createdBy: name(a.created_by) ?? (a.by_patient ? BY_PATIENT : undefined),
        cancelRequestedAt: iso(a.cancel_requested_at),
        confirmedAt: iso(a.confirmed_at),
        confirmedBy: name(a.confirmed_by),
        arrivedAt: iso(a.arrived_at),
        called: a.called_at && a.called_seq !== null ? { at: a.called_at.toISOString(), seq: a.called_seq } : undefined,
        startedAt: iso(a.started_at),
        closedAt: iso(a.closed_at),
        emergencyReason: full ? fact?.emergencyReason : undefined,
        treatmentDeclinedAt: full ? fact?.treatmentDeclinedAt : undefined,
        planId: full ? (a.plan_id ?? undefined) : undefined,
        cancelReason: a.cancel_reason ?? undefined,
        cancelledBy: name(a.cancelled_by),
        cancelledAt: iso(a.cancelled_at),
        reschedules: own.length > 0 ? own.map((m) => ({ at: m.at.toISOString(), fromStart: m.from.toISOString(), toStart: m.to.toISOString(), reason: m.reason, who: name(m.by) ?? (m.channel === 'site' ? BY_PATIENT : undefined) })) : undefined,
        version: a.version,
        patientShortName: p.shortName,
        patientFullName: p.fullName,
        patientPhone: p.phone,
        patientBirthDate: p.birthDate,
        hasMedicalAlert: p.hasMedicalAlert,
        markers: p.markers,
        activeComplaint: p.activeComplaint,
        payment: fact?.payment ?? 'none',
        dueKop: fact?.dueKop ?? 0,
        adminDocsReady: p.adminDocsReady,
        // Какие согласия подписаны, оператор КЦ тоже не видит.
        missingIds: full ? [...kinds].filter((k) => !p.signedIds.includes(k)).map((k) => DOC_LABEL[`ids_${k}`].replace('ИДС: ', '')) : [],
      };
    });
  }
}
