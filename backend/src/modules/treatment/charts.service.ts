import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid } from '../../common/errors';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { PatientReader } from '../patients/patient-reader';
import { PatientsService } from '../patients/patients.service';
import { isOpen, PlanReader } from './plan-reader';
import { PlansService } from './plans.service';
import { FDI } from './teeth';
import type { DentalChartDto, SaveChartDto, ToothStatus } from './treatment.dto';

const now = sql<Date>`now()`;

/** Зубная формула (ЗФ-05): меняется в плане лечения, в запись приёма попадает снимком. */
@Injectable()
export class ChartsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly plans: PlansService,
    private readonly planReader: PlanReader,
    private readonly patients: PatientsService,
    private readonly patientReader: PatientReader,
  ) {}

  async ofPatient(actor: Actor, patientId: string): Promise<DentalChartDto[]> {
    await this.patientReader.row(this.db, actor, patientId);
    await this.patients.logView(actor, patientId);
    return this.load(this.db, patientId);
  }

  /** Все снимки, свежие сверху. */
  async load(db: Db | Trx, patientId: string): Promise<DentalChartDto[]> {
    const rows = await db
      .selectFrom('dental_chart as c')
      .leftJoin('encounter as e', 'e.id', 'c.encounter_id')
      .select(['c.id', 'c.patient_id', 'c.plan_id', 'c.taken_at', 'e.appointment_id'])
      .select((eb) =>
        eb
          .selectFrom('dental_chart_tooth as t')
          .innerJoin('tooth_status as s', 's.id', 't.status_id')
          .select(sql<Record<string, ToothStatus>>`coalesce(jsonb_object_agg(t.tooth, s.code), '{}'::jsonb)`.as('teeth'))
          .whereRef('t.chart_id', '=', 'c.id')
          .as('teeth'),
      )
      .where('c.patient_id', '=', patientId)
      .orderBy('c.taken_at', 'desc')
      .execute();
    return rows.map((c) => ({
      id: c.id,
      patientId: c.patient_id,
      planId: c.plan_id ?? undefined,
      appointmentId: c.appointment_id ?? undefined,
      takenAt: c.taken_at.toISOString(),
      teeth: c.teeth ?? {},
    }));
  }

  /** Снимок этого приёма или сегодняшний снимок плана перезаписывается, прежние остаются. */
  save(actor: Actor, input: SaveChartDto): Promise<void> {
    return this.db.transaction().execute(async (trx) => {
      const plan = await this.planReader.lock(trx, actor.clinicId, input.planId, input.patientId);
      if (!isOpen(plan.status)) throw new ApiException('PLAN_CLOSED', 'План закрыт для изменений.');
      const encounterId = input.appointmentId ? await this.plans.openEncounter(trx, actor, plan, input.appointmentId) : null;
      const own = await trx
        .selectFrom('dental_chart as c')
        .innerJoin('clinic as k', (j) => j.on('k.id', '=', actor.clinicId))
        .select('c.id')
        .where('c.plan_id', '=', plan.id)
        .where('c.encounter_id', 'is not distinct from', encounterId)
        .$if(encounterId === null, (q) => q.where(sql<boolean>`(c.taken_at AT TIME ZONE k.timezone)::date = (now() AT TIME ZONE k.timezone)::date`))
        .executeTakeFirst();
      const chartId = own?.id ?? (await this.insert(trx, actor, plan.patientId, plan.id, encounterId));
      if (own) {
        await trx.updateTable('dental_chart').set({ taken_at: now }).where('id', '=', own.id).execute();
        await trx.deleteFrom('dental_chart_tooth').where('chart_id', '=', own.id).execute();
      }
      await this.fill(trx, chartId, input.teeth);
      await this.audit.write(trx, actor, { action: 'update', entity: 'dental_chart', entityId: chartId, patientId: plan.patientId, summary: `зубная формула сохранена в плане № ${plan.number}` });
    });
  }

  /** При закрытии приёма в него уходит копия последней формулы, если врач её на приёме не менял (карта 043/у). */
  async snapshot(trx: Trx, actor: Actor, e: { id: string; patientId: string; planId: string }): Promise<void> {
    if (await trx.selectFrom('dental_chart').select('id').where('encounter_id', '=', e.id).executeTakeFirst()) return;
    const last = await trx.selectFrom('dental_chart').select('id').where('patient_id', '=', e.patientId).orderBy('taken_at', 'desc').executeTakeFirst();
    if (!last) return;
    const id = await this.insert(trx, actor, e.patientId, e.planId, e.id);
    await trx
      .insertInto('dental_chart_tooth')
      .columns(['chart_id', 'tooth', 'status_id', 'details'])
      .expression((eb) => eb.selectFrom('dental_chart_tooth').select([sql<string>`${id}::uuid`.as('chart_id'), 'tooth', 'status_id', 'details']).where('chart_id', '=', last.id))
      .execute();
  }

  private async insert(trx: Trx, actor: Actor, patientId: string, planId: string, encounterId: string | null): Promise<string> {
    const { id } = await trx.insertInto('dental_chart').values({ patient_id: patientId, plan_id: planId, encounter_id: encounterId, created_by: actor.userId }).returning('id').executeTakeFirstOrThrow();
    return id;
  }

  private async fill(trx: Trx, chartId: string, teeth: Record<string, unknown>): Promise<void> {
    const entries = Object.entries(teeth);
    if (entries.length === 0) return;
    const statuses = new Map((await trx.selectFrom('tooth_status').select(['code', 'id']).where('is_active', '=', true).execute()).map((s) => [s.code, s.id]));
    const rows = entries.map(([tooth, code]) => {
      const status = typeof code === 'string' ? statuses.get(code) : undefined;
      if (!FDI.has(Number(tooth)) || !status) throw invalid('Проверьте зубную формулу.');
      return { chart_id: chartId, tooth: Number(tooth), status_id: status };
    });
    await trx.insertInto('dental_chart_tooth').values(rows).execute();
  }
}
