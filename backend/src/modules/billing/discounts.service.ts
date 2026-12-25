import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { shortNameOf, staffNames } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { AppointmentsService } from '../schedule/appointments.service';
import type { DiscountPresetDto, DiscountPresetInputDto, DiscountRequestDto, DiscountRequestInputDto, VisitDiscountDto } from './billing.dto';

export interface Discount {
  percent: number;
  maxKop: number | null;
  /** Кто разрешил: у типовой — кассир, который её выбрал, у разовой — управляющая. */
  byUserId: string;
  comment: string;
}

/** Скидки (КСС-06). Свой процент администратор ввести не может: только из списка или с согласия управляющей. */
@Injectable()
export class DiscountsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly appointments: AppointmentsService,
  ) {}

  async presets(actor: Actor): Promise<DiscountPresetDto[]> {
    const rows = await this.db.selectFrom('discount_preset').selectAll().where('clinic_id', '=', actor.clinicId).orderBy('created_at').orderBy('name').execute();
    return rows.map((r) => ({ id: r.id, name: r.name, percent: r.percent, maxKop: r.max_kop ?? undefined, active: r.is_active }));
  }

  async addPreset(actor: Actor, input: DiscountPresetInputDto): Promise<void> {
    await this.db
      .transaction()
      .execute(async (trx) => {
        const { id } = await trx.insertInto('discount_preset').values({ clinic_id: actor.clinicId, name: input.name, percent: input.percent, max_kop: input.maxKop }).returning('id').executeTakeFirstOrThrow();
        await this.audit.write(trx, actor, { action: 'create', entity: 'discount_preset', entityId: id, summary: `скидка «${input.name}», ${input.percent} %` });
      })
      .catch((e: { code?: string }) => {
        throw e.code === '23505' ? invalid('Скидка с таким названием уже есть.') : e;
      });
  }

  async setPresetActive(actor: Actor, id: string, active: boolean): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const r = await trx.updateTable('discount_preset').set({ is_active: active }).where('id', '=', id).where('clinic_id', '=', actor.clinicId).returning('name').executeTakeFirst();
      if (!r) throw notFound('Скидка не найдена.');
      await this.audit.write(trx, actor, { action: 'update', entity: 'discount_preset', entityId: id, summary: `скидка «${r.name}» ${active ? 'включена' : 'выключена'}` });
    });
  }

  // ---------------------------------------------------------- разовая скидка

  request(actor: Actor, input: DiscountRequestInputDto): Promise<string> {
    return this.db.transaction().execute(async (trx) => {
      const visit = await this.appointments.lock(trx, actor, input.appointmentId);
      if ((await this.freshDue(trx, input.appointmentId)) === 0) throw new ApiException('NOTHING_DUE', 'За этот визит скидывать нечего: он оплачен или переведён в долг.');
      const live = await trx.selectFrom('discount_request').select('status').where('appointment_id', '=', input.appointmentId).where('status', '<>', 'declined').executeTakeFirst();
      if (live) throw new ApiException('INVALID_STATUS', live.status === 'approved' ? 'Скидка на этот визит уже согласована.' : 'Запрос уже отправлен, управляющая ещё не ответила.');
      const { id } = await trx
        .insertInto('discount_request')
        .values({ clinic_id: actor.clinicId, appointment_id: input.appointmentId, percent: input.percent, reason: input.reason, requested_by: actor.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.write(trx, actor, { action: 'create', entity: 'discount_request', entityId: id, patientId: visit.patientId, summary: `запрошена разовая скидка ${input.percent} %: ${input.reason}` });
      return id;
    });
  }

  async pending(actor: Actor): Promise<DiscountRequestDto[]> {
    const rows = await this.db
      .selectFrom('discount_request as d')
      .innerJoin('appointment as a', 'a.id', 'd.appointment_id')
      .innerJoin('patient as p', 'p.id', 'a.patient_id')
      .selectAll('d')
      .select(['p.last_name', 'p.first_name', 'p.middle_name'])
      .select(sql<number>`(${freshDueSql(sql.ref('d.appointment_id'))})`.as('due'))
      .where('d.clinic_id', '=', actor.clinicId)
      .where('d.status', '=', 'pending')
      .orderBy('d.requested_at')
      .execute();
    const names = await staffNames(this.db, rows.map((r) => r.requested_by));
    return rows
      .filter((r) => r.due > 0) // уже оплаченный без скидки визит решать незачем
      .map((r) => ({ id: r.id, appointmentId: r.appointment_id, patientName: shortNameOf(r), visitDueKop: r.due, percent: r.percent, reason: r.reason, requestedBy: names.get(r.requested_by) ?? '', requestedAt: r.requested_at.toISOString() }));
  }

  async decide(actor: Actor, id: string, approve: boolean): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const d = await trx.selectFrom('discount_request').select(['appointment_id', 'percent', 'status']).where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
      if (!d) throw notFound('Запрос не найден.');
      const visit = await this.appointments.lock(trx, actor, d.appointment_id);
      const done = await trx
        .updateTable('discount_request')
        .set({ status: approve ? 'approved' : 'declined', decided_by: actor.userId, decided_at: sql<Date>`now()` })
        .where('id', '=', id)
        .where('status', '=', 'pending')
        .returning('id')
        .executeTakeFirst();
      if (!done) throw new ApiException('INVALID_STATUS', 'Запрос уже решён. Обновите экран.');
      await this.audit.write(trx, actor, { action: 'update', entity: 'discount_request', entityId: id, patientId: visit.patientId, summary: `разовая скидка ${d.percent} % ${approve ? 'согласована' : 'отклонена'}` });
    });
  }

  async ofVisit(appointmentId: string): Promise<VisitDiscountDto | undefined> {
    const d = await this.db.selectFrom('discount_request').select(['id', 'percent', 'status', 'decided_by']).where('appointment_id', '=', appointmentId).orderBy('requested_at', 'desc').limit(1).executeTakeFirst();
    return d && { id: d.id, percent: d.percent, status: d.status as VisitDiscountDto['status'], decidedBy: d.decided_by ? (await staffNames(this.db, [d.decided_by])).get(d.decided_by) : undefined };
  }

  /** Скидка, выбранная при оплате: действующая типовая или согласованная на этот визит. */
  async resolve(trx: Trx, actor: Actor, id: string, appointmentId: string): Promise<Discount> {
    const preset = await trx.selectFrom('discount_preset').selectAll().where('id', '=', id).where('clinic_id', '=', actor.clinicId).where('is_active', '=', true).executeTakeFirst();
    if (preset) return { percent: preset.percent, maxKop: preset.max_kop, byUserId: actor.userId, comment: preset.name };
    const one = await trx.selectFrom('discount_request').selectAll().where('id', '=', id).where('appointment_id', '=', appointmentId).where('status', '=', 'approved').executeTakeFirst();
    if (!one) throw new ApiException('DISCOUNT_NOT_ALLOWED', 'Эта скидка не действует или не согласована. Обновите экран.');
    return { percent: one.percent, maxKop: null, byUserId: one.decided_by!, comment: `Разовая: ${one.reason}` };
  }

  private async freshDue(trx: Trx, appointmentId: string): Promise<number> {
    const { rows } = await sql<{ due: number }>`${freshDueSql(sql`${appointmentId}::uuid`)}`.execute(trx);
    return rows[0]!.due;
  }
}

/** Сколько визит ждёт кассира: неоплаченное и ещё не переведённое в долг. */
const freshDueSql = (appointmentId: ReturnType<typeof sql>) => sql`
  SELECT coalesce(sum(r.total_kop - rendered_paid(r.id)), 0)::bigint AS due
    FROM rendered_service r JOIN encounter e ON e.id = r.encounter_id
   WHERE e.appointment_id = ${appointmentId} AND r.cancelled_at IS NULL AND r.credited_at IS NULL`;
