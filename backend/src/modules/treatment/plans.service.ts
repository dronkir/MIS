import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { fullNameOf, rub, shortNameOf } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import { type Actor, can } from '../auth/actor';
import { PatientReader } from '../patients/patient-reader';
import type { TimelineEventDto } from '../patients/patients.dto';
import { PatientsService } from '../patients/patients.service';
import { TimelineSources } from '../patients/timeline-sources';
import { PricelistService, type ServiceQuote } from '../pricelist/pricelist.service';
import { StaffService } from '../staff/staff.service';
import { isOpen, type PlanHead, PlanReader } from './plan-reader';
import { formatTeeth, parseTeeth } from './teeth';
import type { AddPlanItemDto, PlanBriefDto, SignedEstimateDto, SignedStageDto, TransferPlanDto, TreatmentPlanDto } from './treatment.dto';

const FIRST_STAGE = 'Этап 1';

type SignedContent = { title: string; patient: string; doctor: string; stages: SignedStageDto[] };

/** Планы лечения (ПЛН). Позиции не меняются и не удаляются: подписанная смета остаётся доказательством. */
@Injectable()
export class PlansService implements OnModuleInit {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly reader: PlanReader,
    private readonly pricelist: PricelistService,
    private readonly patients: PatientsService,
    private readonly patientReader: PatientReader,
    private readonly timeline: TimelineSources,
    private readonly staff: StaffService,
  ) {}

  onModuleInit(): void {
    this.timeline.add((actor, patientId) => this.events(actor, patientId));
  }

  // ---------------------------------------------------------------- чтение

  async one(actor: Actor, id: string): Promise<TreatmentPlanDto> {
    const plan = await this.reader.one(this.db, actor.clinicId, id);
    await this.audit.viewed(actor, { entity: 'treatment_plan', entityId: id, patientId: plan.patientId, summary: `открыт план № ${plan.number}` });
    return plan;
  }

  async ofPatient(actor: Actor, patientId: string): Promise<TreatmentPlanDto[]> {
    await this.patientReader.row(this.db, actor, patientId);
    await this.patients.logView(actor, patientId);
    return this.reader.ofPatient(this.db, actor.clinicId, patientId);
  }

  /** Часть карточки пациента. Без права на планы (оператор КЦ) список пуст. */
  async active(actor: Actor, patientId: string): Promise<PlanBriefDto[]> {
    await this.patientReader.row(this.db, actor, patientId);
    return can(actor, 'plan.view') ? this.reader.activeBriefs(this.db, actor.clinicId, patientId) : [];
  }

  /** Смета в том виде, в каком её подписал пациент (ПЛН-03). */
  async signed(actor: Actor, planId: string, revision: number): Promise<SignedEstimateDto> {
    const r = await this.db
      .selectFrom('treatment_plan_revision as v')
      .innerJoin('treatment_plan as p', 'p.id', 'v.plan_id')
      .innerJoin('app_user as u', 'u.id', 'v.recorded_by')
      .innerJoin('employee as e', 'e.id', 'u.employee_id')
      .select(['v.revision', 'v.content', 'v.total_kop', 'v.signed_at', 'p.number', 'p.patient_id', 'e.last_name', 'e.first_name', 'e.middle_name'])
      .where('v.plan_id', '=', planId)
      .where('v.revision', '=', revision)
      .where('p.clinic_id', '=', actor.clinicId)
      .executeTakeFirst();
    if (!r) throw notFound('Подписанная смета не найдена.');
    await this.audit.viewed(actor, { entity: 'treatment_plan', entityId: planId, patientId: r.patient_id, summary: `открыт план № ${r.number}` });
    const { title, patient, doctor, stages } = r.content as unknown as SignedContent;
    return { revision, signedAt: r.signed_at.toISOString(), totalKop: r.total_kop, planNumber: r.number, title, patientId: r.patient_id, patientName: patient, doctorName: doctor, recordedBy: shortNameOf(r), stages };
  }

  // ------------------------------------------------------------- изменения

  addItem(actor: Actor, planId: string, input: AddPlanItemDto): Promise<void> {
    const teeth = parseTeeth(input.tooth ?? '');
    return this.change(actor, planId, async (trx, plan) => {
      const [service] = await this.pricelist.quote(trx, actor.clinicId, [input.serviceId]);
      const encounterId = input.appointmentId ? await this.openEncounter(trx, actor, plan, input.appointmentId) : undefined;
      const stageId = await this.stage(trx, plan.id, input.stage);
      await this.insertItem(trx, plan.id, stageId, service!, { teeth, encounterId });
      await this.touch(trx, plan.id);
      await this.log(trx, actor, plan, `план № ${plan.number}: добавлена услуга на ${rub(service!.priceKop)}`);
    });
  }

  /** Врач ушёл или заболел: план ведёт другой. Состав, цены и подписи не меняются, оказанное остаётся за прежним врачом. */
  transfer(actor: Actor, planId: string, { doctorId, reason }: TransferPlanDto): Promise<void> {
    return this.change(actor, planId, async (trx, plan) => {
      const doctor = await this.staff.doctor(trx, actor, doctorId);
      if (!doctor) throw notFound('Врач не найден.');
      if (doctor.dismissed) throw invalid('Этот врач больше не работает. Выберите другого.');
      if (doctorId === plan.doctorId) throw invalid('План уже ведёт этот врач.');
      const open = await trx.selectFrom('encounter').select('id').where('plan_id', '=', planId).where('status', '=', 'open').executeTakeFirst();
      if (open) throw new ApiException('INVALID_STATUS', 'По плану идёт приём. Сначала закройте его.');
      const names = new Map((await trx.selectFrom('employee').select(['id', 'last_name', 'first_name', 'middle_name']).where('id', 'in', [plan.doctorId, doctorId]).execute()).map((e) => [e.id, shortNameOf(e)]));
      await trx.updateTable('treatment_plan').set({ doctor_id: doctorId, updated_at: sql<Date>`now()` }).where('id', '=', planId).execute();
      await this.log(trx, actor, plan, `план № ${plan.number} передан: ${names.get(plan.doctorId)} → ${names.get(doctorId)}, причина: ${reason}`);
    });
  }

  addStage(actor: Actor, planId: string, title: string): Promise<void> {
    return this.change(actor, planId, async (trx, plan) => {
      await this.stage(trx, plan.id, title);
      await this.touch(trx, plan.id);
      await this.log(trx, actor, plan, `план № ${plan.number}: этап «${title}»`);
    });
  }

  /** Пациент подписал смету целиком или её изменение. Подписанное сохраняется снимком. */
  agree(actor: Actor, planId: string, version: number): Promise<void> {
    return this.change(actor, planId, async (trx, head) => {
      const plan = await this.reader.one(trx, actor.clinicId, planId);
      if (plan.agreedAt && !plan.items.some((i) => i.pendingSince)) throw new ApiException('INVALID_STATUS', 'Всё в плане уже подписано пациентом.');
      if (plan.items.length === 0) throw invalid('В плане нет услуг: добавьте хотя бы одну.');
      // Пациент подписал бумагу. Если с печати в план что-то добавили, эту услугу он не видел.
      if (plan.version !== version) throw new ApiException('VERSION_CONFLICT', 'План изменился после того, как вы его открыли. Проверьте состав, распечатайте смету заново и получите подпись.');

      const revision = plan.signed.length + 1;
      const totalKop = plan.items.reduce((s, i) => s + i.priceKop, 0);
      await trx
        .insertInto('treatment_plan_revision')
        .values({ plan_id: planId, revision, content: JSON.stringify(await this.content(trx, actor, plan)), total_kop: totalKop, recorded_by: actor.userId })
        .execute();
      await trx.updateTable('treatment_plan_item').set({ agreed_revision: revision }).where('plan_id', '=', planId).where('agreed_revision', 'is', null).execute();
      await this.touch(trx, planId, plan.items.some((i) => i.state === 'done') ? 'in_progress' : 'agreed');
      await this.log(trx, actor, head, `план № ${head.number}: пациент подписал ${revision === 1 ? 'смету' : `изменение, версия ${revision}`} на ${rub(totalKop)}`);
    });
  }

  // ------------------------------------------------ для начала и закрытия приёма

  async create(trx: Trx, actor: Actor, input: { patientId: string; doctorId: string; title: string; stage?: string; services: ServiceQuote[] }): Promise<{ id: string; number: number }> {
    const plan = await trx
      .insertInto('treatment_plan')
      .values({ clinic_id: actor.clinicId, patient_id: input.patientId, doctor_id: input.doctorId, title: input.title, created_by: actor.userId })
      .returning(['id', 'number'])
      .executeTakeFirstOrThrow();
    const stageId = await this.stage(trx, plan.id, input.stage);
    for (const s of input.services) await this.insertItem(trx, plan.id, stageId, s);
    return plan;
  }

  /** Этап по названию; нет — создаётся. Без названия — первый этап плана. */
  async stage(trx: Trx, planId: string, title?: string, first = false): Promise<string> {
    const stages = await trx.selectFrom('treatment_plan_stage').select(['id', 'title', 'position']).where('plan_id', '=', planId).orderBy('position').execute();
    const found = title ? stages.find((s) => s.title === title) : stages[0];
    if (found) return found.id;
    const position = first ? (stages[0]?.position ?? 1) - 1 : (stages.at(-1)?.position ?? 0) + 1;
    const { id } = await trx
      .insertInto('treatment_plan_stage')
      .values({ plan_id: planId, position, title: title ?? FIRST_STAGE })
      .returning('id')
      .executeTakeFirstOrThrow();
    return id;
  }

  async insertItem(trx: Trx, planId: string, stageId: string, s: ServiceQuote, opts: { teeth?: number[]; encounterId?: string } = {}): Promise<string> {
    const { id } = await trx
      .insertInto('treatment_plan_item')
      .values({
        plan_id: planId,
        stage_id: stageId,
        service_id: s.id,
        code: s.code,
        name: s.name,
        ids_kind: s.idsKind,
        is_consultation: s.isConsultation,
        includes: s.includes,
        unit_price_kop: s.priceKop,
        teeth: opts.teeth ?? [],
        added_in_encounter_id: opts.encounterId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return id;
  }

  /** План изменился: прежняя распечатка больше не годится для подписи. */
  async touch(trx: Trx, planId: string, status?: 'agreed' | 'in_progress'): Promise<void> {
    await trx
      .updateTable('treatment_plan')
      .set({ version: sql`version + 1`, updated_at: sql<Date>`now()`, ...(status && { status }) })
      .where('id', '=', planId)
      .execute();
  }

  /** Идущий приём этого врача по этому плану. План заблокирован, поэтому приём не закроется до конца транзакции. */
  async openEncounter(trx: Trx, actor: Actor, plan: PlanHead, appointmentId: string): Promise<string> {
    const e = await trx.selectFrom('encounter').select(['id', 'doctor_id', 'plan_id', 'status']).where('appointment_id', '=', appointmentId).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
    if (!e || e.status !== 'open' || e.plan_id !== plan.id) throw new ApiException('INVALID_STATUS', 'Это можно сделать только в идущем приёме по этому плану.');
    if (e.doctor_id !== actor.doctorId) throw notTreating();
    return e.id;
  }

  // ------------------------------------------------------------- внутреннее

  private change(actor: Actor, planId: string, fn: (trx: Trx, plan: PlanHead) => Promise<void>): Promise<void> {
    return this.db.transaction().execute(async (trx) => {
      const plan = await this.reader.lock(trx, actor.clinicId, planId);
      if (!isOpen(plan.status)) throw new ApiException('PLAN_CLOSED', 'План закрыт для изменений.');
      await fn(trx, plan);
    });
  }

  private log(trx: Trx, actor: Actor, plan: PlanHead, summary: string): Promise<void> {
    return this.audit.write(trx, actor, { action: 'update', entity: 'treatment_plan', entityId: plan.id, patientId: plan.patientId, summary });
  }

  private async content(trx: Trx, actor: Actor, plan: TreatmentPlanDto): Promise<SignedContent> {
    const patient = await this.patientReader.row(trx, actor, plan.patientId);
    const doctor = await trx.selectFrom('employee').select(['last_name', 'first_name', 'middle_name']).where('id', '=', plan.doctorId).executeTakeFirstOrThrow();
    const codes = new Map((await trx.selectFrom('treatment_plan_item').select(['id', 'code']).where('plan_id', '=', plan.id).execute()).map((i) => [i.id, i.code]));
    return {
      title: plan.title,
      patient: fullNameOf(patient),
      doctor: fullNameOf(doctor),
      stages: plan.stages
        .map((title) => ({
          title,
          items: plan.items.filter((i) => i.stage === title).map(({ id, name, tooth, includes, priceKop }) => ({ id, code: codes.get(id)!, name, tooth, includes, priceKop })),
        }))
        .filter((s) => s.items.length > 0),
    };
  }

  /** ПАЦ-06: подписи смет и закрытые приёмы. */
  private async events(actor: Actor, patientId: string): Promise<TimelineEventDto[]> {
    if (!can(actor, 'plan.view')) return [];
    const signed = await this.db
      .selectFrom('treatment_plan_revision as v')
      .innerJoin('treatment_plan as p', 'p.id', 'v.plan_id')
      .select(['v.plan_id', 'v.revision', 'v.signed_at', 'v.total_kop', 'v.content', 'p.number', 'p.title'])
      .where('p.patient_id', '=', patientId)
      .where('p.clinic_id', '=', actor.clinicId)
      .execute();
    const closed = await this.db
      .selectFrom('encounter as c')
      .innerJoin('treatment_plan as p', 'p.id', 'c.plan_id')
      .innerJoin('employee as e', 'e.id', 'c.doctor_id')
      .leftJoin('rendered_service as r', (j) => j.onRef('r.encounter_id', '=', 'c.id').on('r.cancelled_at', 'is', null))
      .select(['c.id', 'c.closed_at', 'p.number', 'p.title', 'e.last_name', 'e.first_name', 'e.middle_name'])
      .select((eb) => [eb.fn.count<number>('r.id').as('n'), sql<number>`coalesce(sum(r.total_kop), 0)::bigint`.as('total')])
      .where('c.patient_id', '=', patientId)
      .where('c.clinic_id', '=', actor.clinicId)
      .where('c.status', '=', 'closed')
      .groupBy(['c.id', 'p.id', 'e.id'])
      .execute();
    return [
      ...signed.map((s) => ({
        id: `pl-${s.plan_id}-${s.revision}`,
        at: s.signed_at.toISOString(),
        type: 'plan' as const,
        text: `План лечения № ${s.number} «${s.title}»: ${s.revision === 1 ? 'смета подписана пациентом' : `подписано изменение, версия ${s.revision}`}`,
        // План могли передать: в смете остаётся врач, который вёл его при подписи.
        who: initials((s.content as unknown as SignedContent).doctor),
        amountKop: s.total_kop,
      })),
      ...closed.map((c) => ({
        id: `v-${c.id}`,
        at: c.closed_at!.toISOString(),
        type: 'visit' as const,
        text: `План № ${c.number} «${c.title}» · ${c.n} усл. · приём закрыт`,
        who: shortNameOf(c),
        amountKop: c.total,
      })),
    ];
  }
}

const initials = (fullName: string) => fullName.split(' ').map((w, n) => (n ? `${w[0]}.` : w)).join(' ');

export const notTreating = () => new ApiException('NOT_TREATING_DOCTOR', 'Это приём другого врача.', 403);
