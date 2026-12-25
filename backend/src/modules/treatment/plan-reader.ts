import { Injectable, Module } from '@nestjs/common';
import { ApiException, notFound } from '../../common/errors';
import type { Db, Trx } from '../../db/database';
import { LedgerModule } from '../billing/ledger.service';
import type { IdsKind } from '../pricelist/pricelist.dto';
import { EncounterReader } from './encounter-reader';
import { formatTeeth } from './teeth';
import type { PlanBriefDto, PlanItemDto, PlanStatus, TreatmentPlanDto } from './treatment.dto';

export const isOpen = (status: string) => status === 'draft' || status === 'agreed' || status === 'in_progress';

export interface PlanHead {
  id: string;
  number: number;
  title: string;
  patientId: string;
  doctorId: string;
  status: PlanStatus;
  version: number;
}

/** Планы лечения для чтения. Не зависит от «Записи», поэтому она может проверить план при записи (ПЛН-05). */
@Injectable()
export class PlanReader {
  constructor(private readonly encounters: EncounterReader) {}

  /** Заблокированная строка плана своей клиники: все изменения одного плана идут по очереди. */
  async lock(trx: Trx, clinicId: string, id: string, patientId?: string): Promise<PlanHead> {
    const p = await trx
      .selectFrom('treatment_plan')
      .select(['id', 'number', 'title', 'patient_id', 'doctor_id', 'status', 'version'])
      .where('id', '=', id)
      .where('clinic_id', '=', clinicId)
      .$if(patientId !== undefined, (q) => q.where('patient_id', '=', patientId!))
      .forUpdate()
      .executeTakeFirst();
    if (!p) throw notFound(patientId ? 'План не найден у этого пациента.' : 'План не найден.');
    return { id: p.id, number: p.number, title: p.title, patientId: p.patient_id, doctorId: p.doctor_id, status: p.status as PlanStatus, version: p.version };
  }

  /** План этого пациента, по нему ещё можно лечить. */
  async assertOpen(trx: Trx, clinicId: string, patientId: string, planId: string): Promise<PlanHead> {
    const p = await this.lock(trx, clinicId, planId, patientId);
    if (!isOpen(p.status)) throw new ApiException('PLAN_CLOSED', `План № ${p.number} ${p.status === 'completed' ? 'завершён' : 'отменён'}: начните новое лечение.`);
    return p;
  }

  async one(db: Db | Trx, clinicId: string, id: string): Promise<TreatmentPlanDto> {
    const [plan] = await this.load(db, clinicId, { id });
    if (!plan) throw notFound('План не найден.');
    return plan;
  }

  ofPatient(db: Db | Trx, clinicId: string, patientId: string): Promise<TreatmentPlanDto[]> {
    return this.load(db, clinicId, { patientId });
  }

  /** Незавершённые лечения, свежие сверху. */
  async activeBriefs(db: Db | Trx, clinicId: string, patientId: string): Promise<PlanBriefDto[]> {
    const plans = (await this.ofPatient(db, clinicId, patientId)).filter((p) => isOpen(p.status)).reverse();
    return plans.map((p) => ({
      id: p.id,
      number: p.number,
      title: p.title,
      doctorId: p.doctorId,
      status: p.status,
      doneCount: p.items.filter((i) => i.state === 'done').length,
      itemCount: p.items.length,
      totalKop: p.items.reduce((s, i) => s + i.priceKop, 0),
      paidKop: p.items.reduce((s, i) => s + i.paidKop, 0),
    }));
  }

  async hasPlans(trx: Trx, doctorId: string): Promise<boolean> {
    return Boolean(await trx.selectFrom('treatment_plan').select('id').where('doctor_id', '=', doctorId).limit(1).executeTakeFirst());
  }

  private async load(db: Db | Trx, clinicId: string, by: { id: string } | { patientId: string }): Promise<TreatmentPlanDto[]> {
    const plans = await db
      .selectFrom('treatment_plan')
      .selectAll()
      .where('clinic_id', '=', clinicId)
      .$if('id' in by, (q) => q.where('id', '=', (by as { id: string }).id))
      .$if('patientId' in by, (q) => q.where('patient_id', '=', (by as { patientId: string }).patientId))
      .orderBy('created_at')
      .orderBy('number')
      .execute();
    if (plans.length === 0) return [];
    const ids = plans.map((p) => p.id);
    const stages = await db.selectFrom('treatment_plan_stage').select(['id', 'plan_id', 'title']).where('plan_id', 'in', ids).orderBy('position').execute();
    const revisions = await db.selectFrom('treatment_plan_revision').select(['plan_id', 'revision', 'signed_at', 'total_kop']).where('plan_id', 'in', ids).orderBy('revision').execute();
    const items = await db
      .selectFrom('treatment_plan_item as i')
      .leftJoin('rendered_service as r', (j) => j.onRef('r.plan_item_id', '=', 'i.id').on('r.cancelled_at', 'is', null))
      .leftJoin('encounter as e', 'e.id', 'i.added_in_encounter_id')
      .select(['i.id', 'i.plan_id', 'i.stage_id', 'i.service_id', 'i.name', 'i.teeth', 'i.includes', 'i.unit_price_kop', 'i.status', 'i.agreed_revision', 'i.ids_kind', 'i.is_consultation', 'i.created_at'])
      .select(['r.id as rendered_id', 'r.rendered_at', 'e.appointment_id as added_in'])
      .where('i.plan_id', 'in', ids)
      .orderBy('i.seq')
      .execute();
    const paid = await this.encounters.paid(db, items.flatMap((i) => i.rendered_id ?? []));
    const stageTitle = new Map(stages.map((s) => [s.id, s.title]));

    return plans.map((p) => {
      const signed = revisions.filter((r) => r.plan_id === p.id).map((r) => ({ revision: r.revision, signedAt: r.signed_at.toISOString(), totalKop: r.total_kop }));
      return {
        id: p.id,
        number: p.number,
        title: p.title,
        patientId: p.patient_id,
        doctorId: p.doctor_id,
        createdAt: p.created_at.toISOString(),
        agreedAt: signed[0]?.signedAt,
        status: p.status as PlanStatus,
        version: p.version,
        signed,
        stages: stages.filter((s) => s.plan_id === p.id).map((s) => s.title),
        items: items
          .filter((i) => i.plan_id === p.id)
          .map((i): PlanItemDto => {
            const done = i.status === 'done';
            // Консультация при отказе от лечения подписи не требует (ПЛН-07).
            const pending = signed.length > 0 && i.agreed_revision === null && !(done && i.is_consultation);
            return {
              id: i.id,
              stage: stageTitle.get(i.stage_id)!,
              tooth: formatTeeth(i.teeth),
              serviceId: i.service_id,
              name: i.name,
              includes: i.includes,
              idsKind: i.ids_kind as IdsKind,
              consultation: i.is_consultation,
              priceKop: i.unit_price_kop,
              state: done ? 'done' : 'planned',
              doneAt: i.rendered_at?.toISOString(),
              paidKop: (i.rendered_id && paid.get(i.rendered_id)?.paidKop) || 0,
              discountKop: (i.rendered_id && paid.get(i.rendered_id)?.discountKop) || undefined,
              addedOnVisit: i.added_in ? { appointmentId: i.added_in, at: i.created_at.toISOString() } : undefined,
              pendingSince: pending ? i.created_at.toISOString() : undefined,
            };
          }),
      };
    });
  }
}

/** Отдельно от TreatmentModule: приёму нужна «Запись», а «Записи» нужны сведения о планах и приёмах. */
@Module({ imports: [LedgerModule], providers: [PlanReader, EncounterReader], exports: [PlanReader, EncounterReader] })
export class TreatmentReadModule {}
