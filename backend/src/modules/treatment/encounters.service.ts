import { Injectable } from '@nestjs/common';
import { type Selectable, sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { clinicToday } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import type { Encounter } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { type Actor, can } from '../auth/actor';
import { LedgerService } from '../billing/ledger.service';
import { PatientReader } from '../patients/patient-reader';
import { DOC_LABEL, PatientsService } from '../patients/patients.service';
import type { SignedKind } from '../patients/patients.dto';
import { DirectoriesService } from '../pricelist/directories.service';
import { PricelistService } from '../pricelist/pricelist.service';
import { AppointmentsService } from '../schedule/appointments.service';
import { ChartsService } from './charts.service';
import { EncounterReader } from './encounter-reader';
import { PlanReader } from './plan-reader';
import { notTreating, PlansService } from './plans.service';
import type {
  CloseEncounterDto,
  CloseServiceDto,
  DiarySnippetDto,
  EncounterDiagnosisDto,
  EncounterDto,
  EncounterInputDto,
  EncounterViewDto,
  StartVisitDto,
  StartVisitResultDto,
} from './treatment.dto';

const now = sql<Date>`now()`;
const URGENT_STAGE = 'Неотложная помощь';
const CONSULT_STAGE = 'Консультация';

type Diary = Omit<EncounterDto, 'appointmentId' | 'draftSavedAt' | 'versions'>;
type EncounterRow = Selectable<Encounter>;

/** Приём (ДНВ). Начинается с выбора лечения, оказать можно только подписанное пациентом (ПЛН-05…07). */
@Injectable()
export class EncountersService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly appointments: AppointmentsService,
    private readonly patients: PatientsService,
    private readonly patientReader: PatientReader,
    private readonly pricelist: PricelistService,
    private readonly directories: DirectoriesService,
    private readonly plans: PlansService,
    private readonly planReader: PlanReader,
    private readonly encounterReader: EncounterReader,
    private readonly charts: ChartsService,
    private readonly ledger: LedgerService,
  ) {}

  // ---------------------------------------------------------------- чтение

  async view(actor: Actor, appointmentId: string): Promise<EncounterViewDto> {
    const [appointment] = await this.appointments.views(actor, [appointmentId]);
    if (!appointment) throw notFound('Визит не найден.');
    const { patientId } = appointment;
    await this.audit.viewed(actor, { entity: 'encounter', entityId: appointmentId, patientId, summary: 'открыта запись приёма' });
    const row = await this.db.selectFrom('encounter').selectAll().where('appointment_id', '=', appointmentId).executeTakeFirst();
    const planId = row?.plan_id ?? appointment.planId;
    const [encounter, facts, charts, medicalAlerts, plan] = await Promise.all([
      this.diary(appointmentId, row),
      this.encounterReader.facts(this.db, [appointmentId]),
      this.charts.load(this.db, patientId),
      this.patientReader.medicalAlerts(patientId),
      planId ? this.planReader.one(this.db, actor.clinicId, planId) : undefined,
    ]);
    return { appointment, encounter, services: facts.get(appointmentId)?.services ?? [], charts, medicalAlerts, plan };
  }

  /** ДНВ-02: шаблоны текста вошедшего врача. */
  async snippets(actor: Actor): Promise<DiarySnippetDto[]> {
    const rows = await this.db
      .selectFrom('text_snippet')
      .select(['title', 'field', 'body as text'])
      .where('owner_id', '=', actor.employeeId)
      .where('deleted_at', 'is', null)
      .where('field', '<>', 'anamnesis') // меню экрана приёма таких шаблонов пока не знает
      .orderBy('title')
      .execute();
    return rows.map((r) => ({ ...r, field: r.field as DiarySnippetDto['field'] }));
  }

  // ---------------------------------------------------------------- начало

  start(actor: Actor, appointmentId: string, input: StartVisitDto): Promise<StartVisitResultDto> {
    const { planId, newPlan, emergencyReason } = input;
    if (Boolean(planId) === Boolean(newPlan)) throw invalid('Выберите лечение: продолжить один из планов или начать новое.');
    // Новое лечение создаёт план, поэтому одного права начинать приём мало.
    if (newPlan && !can(actor, 'plan.edit')) throw new ApiException('PERMISSION_DENIED', 'Недостаточно прав для этого действия.', 403);

    return this.db.transaction().execute(async (trx) => {
      const a = await this.appointments.lock(trx, actor, appointmentId);
      if (a.doctorId !== actor.doctorId) throw notTreating();
      if (a.status !== 'arrived') throw new ApiException('INVALID_STATUS', 'Начать приём можно только после отметки «Пришёл».');
      await this.patientReader.row(trx, actor, a.patientId, true);

      const services = await this.pricelist.kinds(trx, actor.clinicId, a.serviceIds);
      const signed = await this.signedDocs(trx, actor, a.patientId);
      const ids = new Set(services.flatMap((s) => (s.idsKind ? [`ids_${s.idsKind}` as const] : [])));
      // Визит без услуг: первичный осмотр тоже вмешательство (ст. 20 323-ФЗ).
      if (ids.size === 0) ids.add('ids_therapy');
      const missing = (['contract', 'pd_consent', ...ids] as SignedKind[]).filter((k) => !signed.has(k));
      if (missing.length > 0 && !emergencyReason) throw new ApiException('CONSENTS_MISSING', `Нет документов: ${missing.map((k) => DOC_LABEL[k]).join(', ')}.`);

      const fast = Boolean(newPlan?.urgent || emergencyReason);
      const own = planId ? await this.planReader.assertOpen(trx, actor.clinicId, a.patientId, planId) : undefined;
      if (own && own.doctorId !== a.doctorId) throw new ApiException('NOT_TREATING_DOCTOR', `План № ${own.number} ведёт другой врач. Начните новое лечение или попросите управляющую передать план.`, 403);
      const plan = own
        ? own
        : await this.plans.create(trx, actor, {
            patientId: a.patientId,
            doctorId: a.doctorId,
            title: newPlan!.title,
            stage: fast ? URGENT_STAGE : undefined,
            // Услуги из записи — первые позиции плана. Ушедшие в архив врач заменит сам.
            services: fast ? [] : await this.pricelist.quote(trx, actor.clinicId, a.serviceIds.filter((id) => services.some((s) => s.id === id && s.active))),
          });

      const { id } = await trx
        .insertInto('encounter')
        .values({ clinic_id: actor.clinicId, appointment_id: a.id, patient_id: a.patientId, doctor_id: a.doctorId, plan_id: plan.id, emergency_reason: emergencyReason })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.appointments.start(trx, actor, a.id, plan.id);
      const kind = emergencyReason ? 'экстренный приём без согласия начат' : 'приём начат';
      await this.log(trx, actor, id, a.patientId, 'create', `${kind}: ${planId ? 'в рамках плана' : 'новое лечение, план'} № ${plan.number}`);
      return { planId: plan.id, next: planId || fast ? 'visit' : 'plan' };
    });
  }

  // ------------------------------------------------------------ идущий приём

  async saveDraft(actor: Actor, appointmentId: string, input: EncounterInputDto): Promise<string> {
    return this.db.transaction().execute(async (trx) => {
      const e = await this.lockOpen(trx, actor, appointmentId, 'Черновик сохраняется только в идущем приёме.');
      const draft = await this.clean(trx, input);
      const { draft_saved_at } = await trx
        .updateTable('encounter')
        .set({ draft: JSON.stringify(draft), draft_saved_at: now })
        .where('id', '=', e.id)
        .returning('draft_saved_at')
        .executeTakeFirstOrThrow();
      return draft_saved_at!.toISOString();
    });
  }

  /** ПЛН-07: пациент отказался от лечения, дальше только консультация. */
  async declineTreatment(actor: Actor, appointmentId: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const e = await this.lockOpen(trx, actor, appointmentId, 'Отметить отказ от лечения можно только в идущем приёме.');
      if (e.treatment_declined_at) return;
      await trx.updateTable('encounter').set({ treatment_declined_at: now, treatment_declined_by: actor.userId }).where('id', '=', e.id).execute();
      await this.log(trx, actor, e.id, e.patient_id, 'update', 'пациент отказался от лечения, в приёме только консультация');
    });
  }

  close(actor: Actor, appointmentId: string, input: CloseEncounterDto): Promise<void> {
    return this.db.transaction().execute(async (trx) => {
      const e = await this.lockOpen(trx, actor, appointmentId, 'Закрыть можно только начатый приём.');
      if (input.diagnoses.length === 0) throw invalid('Укажите диагноз по МКБ-10.');
      if (!input.treatment.trim()) throw invalid('Заполните поле «Лечение».');
      if (input.services.length === 0) throw invalid('Добавьте оказанные услуги: без них администратор не сможет принять оплату.');
      const diary = await this.clean(trx, input);
      await this.patientReader.row(trx, actor, e.patient_id, true);
      const plan = await this.planReader.lock(trx, actor.clinicId, e.plan_id);

      const items = await this.itemsToRender(trx, actor, e, plan.number, input.services);
      const rendered = await trx
        .insertInto('rendered_service')
        .values(items.map((i) => ({ clinic_id: actor.clinicId, encounter_id: e.id, patient_id: e.patient_id, doctor_id: e.doctor_id, plan_id: e.plan_id, plan_item_id: i.id, service_id: i.service_id, unit_price_kop: i.unit_price_kop })))
        .returning('id')
        .execute();
      await this.ledger.charge(trx, rendered.map((r) => r.id));
      await trx.updateTable('treatment_plan_item').set({ status: 'done' }).where('id', 'in', items.map((i) => i.id)).execute();
      // Черновик остаётся черновиком: консультация при отказе и экстренная помощь подписи не заменяют.
      await this.plans.touch(trx, e.plan_id, plan.status === 'agreed' ? 'in_progress' : undefined);

      await this.writeVersion(trx, actor, e, diary);
      await this.charts.snapshot(trx, actor, { id: e.id, patientId: e.patient_id, planId: e.plan_id });
      if (diary.recallWeeks) await this.planRecall(trx, actor, e, diary.recallWeeks);
      await this.appointments.complete(trx, actor, appointmentId);

      const { start } = await this.appointments.lock(trx, actor, appointmentId);
      const visitDay = (await clinicToday(trx, actor.clinicId, new Date(start))).split('-').reverse().join('.');
      await this.patients.resolveVisitComplaints(trx, actor, e.patient_id, appointmentId, `Закрыта приёмом ${visitDay}`);
      await this.log(trx, actor, e.id, e.patient_id, 'update', `приём закрыт, услуг: ${items.length}, план № ${plan.number}`);
    });
  }

  // ------------------------------------------------------------- внутреннее

  /** Визит блокируется первым, как и в «Записи», затем приём. */
  private async lockOpen(trx: Trx, actor: Actor, appointmentId: string, message: string): Promise<EncounterRow> {
    const a = await this.appointments.lock(trx, actor, appointmentId);
    if (a.doctorId !== actor.doctorId) throw notTreating();
    const e = await trx.selectFrom('encounter').selectAll().where('appointment_id', '=', appointmentId).forUpdate().executeTakeFirst();
    if (a.status !== 'in_chair' || e?.status !== 'open') throw new ApiException('INVALID_STATUS', message);
    return e as EncounterRow;
  }

  /** ПЛН-06, ПЛН-07: проверяет каждую услугу и возвращает позиции плана. Те же правила держит триггер БД. */
  private async itemsToRender(trx: Trx, actor: Actor, e: EncounterRow, planNumber: number, services: CloseServiceDto[]) {
    const declined = e.treatment_declined_at !== null;
    const wanted = services.map((s) => ({ ...s }));

    // Консультация при отказе записывается в план отдельной позицией, чтобы факт сходился с планом.
    if (declined) {
      const extra = wanted.filter((s) => !s.planItemId);
      const quotes = await this.pricelist.quote(trx, actor.clinicId, extra.map((s) => s.serviceId));
      const treatment = quotes.filter((q) => !q.isConsultation);
      if (treatment.length > 0) throw onlyConsultation(treatment);
      for (const [n, quote] of quotes.entries()) {
        const stageId = await this.plans.stage(trx, e.plan_id, CONSULT_STAGE, true);
        extra[n]!.planItemId = await this.plans.insertItem(trx, e.plan_id, stageId, quote, { encounterId: e.id });
      }
    }

    const ids = wanted.flatMap((s) => s.planItemId ?? []);
    const found =
      ids.length === 0
        ? []
        : await trx
            .selectFrom('treatment_plan_item')
            .select(['id', 'service_id', 'name', 'ids_kind', 'is_consultation', 'unit_price_kop', 'status', 'agreed_revision'])
            .where('plan_id', '=', e.plan_id)
            .where('id', 'in', ids)
            .execute();
    const byId = new Map(found.map((i) => [i.id, i]));

    const outside = wanted.filter((s) => byId.get(s.planItemId ?? '')?.service_id !== s.serviceId);
    if (outside.length > 0) {
      const names = await this.pricelist.kinds(trx, actor.clinicId, outside.map((s) => s.serviceId));
      throw new ApiException('NOT_IN_PLAN', `Услуг нет в плане № ${planNumber}: ${list(names) || 'неизвестная услуга'}. Добавьте их в план и получите подпись пациента.`);
    }
    if (new Set(ids).size !== ids.length) throw invalid('Одна и та же позиция плана указана дважды.');
    const items = ids.map((id) => byId.get(id)!);

    const treatment = declined ? items.filter((i) => !i.is_consultation) : [];
    if (treatment.length > 0) throw onlyConsultation(treatment);
    const unsigned = items.filter((i) => i.agreed_revision === null && !e.emergency_reason && !declined);
    if (unsigned.length > 0) throw new ApiException('PLAN_NOT_AGREED', `Пациент не подписал: ${list(unsigned)}. Распечатайте план и отметьте подпись.`);
    const done = items.filter((i) => i.status !== 'planned');
    if (done.length > 0) throw invalid(`Уже выполнено: ${list(done)}.`);
    const signed = await this.signedDocs(trx, actor, e.patient_id);
    const noIds = items.filter((i) => !signed.has(`ids_${i.ids_kind}` as SignedKind) && !e.emergency_reason);
    if (noIds.length > 0) throw new ApiException('CONSENTS_MISSING', `Нет ИДС на услуги: ${list(noIds)}.`);
    return items;
  }

  private async signedDocs(trx: Trx, actor: Actor, patientId: string): Promise<Set<SignedKind>> {
    return new Set((await this.patientReader.briefs(actor, [patientId], trx)).get(patientId)!.signed);
  }

  /** Названия диагнозов — из справочника, а не из запроса. */
  private async clean(trx: Trx, i: EncounterInputDto): Promise<Diary> {
    const names = await this.directories.diagnosisNames(trx, i.diagnoses.map((d) => d.code));
    return {
      complaints: i.complaints.trim(),
      anamnesis: i.anamnesis.trim(),
      objective: i.objective.trim(),
      treatment: i.treatment.trim(),
      recommendations: i.recommendations.trim(),
      diagnoses: i.diagnoses.map((d) => ({ code: d.code, name: names.get(d.code)!, tooth: d.tooth })),
      recallWeeks: i.recallWeeks ?? null,
    };
  }

  private async writeVersion(trx: Trx, actor: Actor, e: EncounterRow, d: Diary): Promise<void> {
    const version = e.current_version + 1;
    const { id } = await trx
      .insertInto('encounter_version')
      .values({
        encounter_id: e.id,
        version,
        complaints: d.complaints,
        anamnesis: d.anamnesis,
        objective: d.objective,
        treatment: d.treatment,
        recommendations: d.recommendations,
        recall_weeks: d.recallWeeks,
        created_by: actor.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('encounter_diagnosis')
      .values(d.diagnoses.map((x, n) => ({ encounter_version_id: id, position: n + 1, icd10_code: x.code, title: x.name, tooth: x.tooth ? Number(x.tooth) : null })))
      .execute();
    await trx.updateTable('encounter').set({ status: 'closed', closed_at: now, current_version: version, draft: null, draft_saved_at: null }).where('id', '=', e.id).execute();
  }

  /** ДНВ-07: срок считается от сегодняшнего дня клиники. */
  private async planRecall(trx: Trx, actor: Actor, e: EncounterRow, weeks: number): Promise<void> {
    const today = await clinicToday(trx, actor.clinicId);
    await trx
      .insertInto('recall_task')
      .values({ patient_id: e.patient_id, encounter_id: e.id, doctor_id: e.doctor_id, due_date: sql<string>`${today}::date + ${weeks * 7}::int`, note: `Врач назначил повторный визит через ${weeks} нед.` })
      .execute();
  }

  private async diary(appointmentId: string, e: EncounterRow | undefined): Promise<EncounterDto> {
    if (e && e.current_version > 0) {
      const v = await this.db.selectFrom('encounter_version').selectAll().where('encounter_id', '=', e.id).where('version', '=', e.current_version).executeTakeFirstOrThrow();
      const diagnoses = await this.db.selectFrom('encounter_diagnosis').select(['icd10_code', 'title', 'tooth']).where('encounter_version_id', '=', v.id).orderBy('position').execute();
      return {
        appointmentId,
        complaints: v.complaints ?? '',
        anamnesis: v.anamnesis ?? '',
        objective: v.objective ?? '',
        treatment: v.treatment ?? '',
        recommendations: v.recommendations ?? '',
        diagnoses: diagnoses.map((d): EncounterDiagnosisDto => ({ code: d.icd10_code, name: d.title, tooth: d.tooth === null ? undefined : String(d.tooth) })),
        recallWeeks: v.recall_weeks,
        versions: e.current_version,
      };
    }
    if (e?.draft) return { appointmentId, ...(e.draft as unknown as Diary), draftSavedAt: e.draft_saved_at!.toISOString(), versions: 0 };
    // Жалоба со слов пациента при записи — черновик для врача.
    const complaints = await this.patients.visitComplaint(this.db, appointmentId);
    return { appointmentId, complaints, anamnesis: '', objective: '', treatment: '', recommendations: '', diagnoses: [], recallWeeks: null, versions: 0 };
  }

  private log(trx: Trx, actor: Actor, id: string, patientId: string, action: string, summary: string): Promise<void> {
    return this.audit.write(trx, actor, { action, entity: 'encounter', entityId: id, patientId, summary });
  }
}

const list = (items: { name: string }[]) => items.map((i) => i.name).join(', ');
const onlyConsultation = (items: { name: string }[]) => new ApiException('TREATMENT_DECLINED', `Пациент отказался от лечения: можно только консультацию. Уберите: ${list(items)}.`);
