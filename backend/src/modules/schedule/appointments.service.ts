import { HttpStatus, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { localDateTime } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import { type Actor, type Author, can, type ClinicScope, type Visitor } from '../auth/actor';
import type { Permission } from '../auth/permissions';
import { PatientReader } from '../patients/patient-reader';
import { PatientsService } from '../patients/patients.service';
import { DirectoriesService } from '../pricelist/directories.service';
import { PricelistService } from '../pricelist/pricelist.service';
import { RosterStore } from '../roster/roster.store';
import { ShiftsService } from '../roster/shifts.service';
import { PlanReader } from '../treatment/plan-reader';
import { AppointmentReader } from './appointment.reader';
import type { AppointmentStatus, AppointmentViewDto, NewAppointmentDto, RescheduleDto, SetStatusDto } from './schedule.dto';
import { BREAK_REASON, clinicDays } from './schedule.service';
import { WaitlistService } from './waitlist.service';

export const STATUS_LABEL: Record<AppointmentStatus, string> = {
  booked: 'Записан',
  confirmed: 'Подтвердил',
  arrived: 'Пришёл',
  in_chair: 'В кресле',
  completed: 'Завершён',
  no_show: 'Не пришёл',
  cancelled: 'Отменён',
};

/** Какое право нужно, чтобы поставить статус вручную (РАС-05). */
const STATUS_PERMISSION: Record<Exclude<AppointmentStatus, 'in_chair' | 'completed'>, Permission> = {
  booked: 'appointment.manage',
  confirmed: 'appointment.manage',
  cancelled: 'appointment.manage',
  arrived: 'appointment.arrive',
  no_show: 'appointment.arrive',
};
/** Откуда можно перейти. Приём начинает и закрывает блок «План и приём» через start и complete. */
const FROM: Record<AppointmentStatus, AppointmentStatus[]> = {
  booked: ['confirmed', 'arrived', 'no_show'],
  confirmed: ['booked'],
  arrived: ['booked', 'confirmed'],
  no_show: ['booked', 'confirmed'],
  cancelled: ['booked', 'confirmed'],
  in_chair: ['arrived'],
  completed: ['in_chair'],
};
const MOVABLE: AppointmentStatus[] = ['booked', 'confirmed'];
/** Отметку, поставленную по ошибке, можно вернуть, пока приём не начат. */
const UNDOABLE: AppointmentStatus[] = ['arrived', 'no_show'];

const now = sql<Date>`now()`;
/** За сутки пациент выбирает время, уже зная свои планы: такой визит сразу подтверждён (ЛК-03). */
const CONFIRMED_MS = 24 * 3_600_000;

const range = (start: Date, end: Date) => sql<string>`tstzrange(${start}, ${end})`;

export interface Visit {
  id: string;
  patientId: string;
  doctorId: string;
  roomId: string;
  status: AppointmentStatus;
  version: number;
  planId: string | null;
  serviceIds: string[];
  start: Date;
  end: Date;
  cancelRequested: boolean;
}

/** Правила кабинета, которые нужно проверить уже под блокировкой пациента. */
export type PatientCheck = (trx: Trx, slot: { start: Date; end: Date }) => Promise<void>;

const channelOf = (by: Author) => (by.userId === undefined ? by.channel : 'staff');
const WHERE = { site: 'на сайте', mobile: 'в приложении' };
const fresh = (by: Author, start: Date) =>
  !by.userId && start.getTime() - Date.now() <= CONFIRMED_MS ? { status: 'confirmed' as const, confirmed_at: now } : { status: 'booked' as const, confirmed_at: null };

/**
 * Жизнь визита (РАС-03…07, КЦ-04). Порядок блокировок: очередь записи клиники, график, визит, пациент, лист ожидания, план;
 * журнал действий — последним.
 */
@Injectable()
export class AppointmentsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly reader: AppointmentReader,
    private readonly patients: PatientReader,
    private readonly cards: PatientsService,
    private readonly pricelist: PricelistService,
    private readonly directories: DirectoriesService,
    private readonly shifts: ShiftsService,
    private readonly roster: RosterStore,
    private readonly waitlist: WaitlistService,
    private readonly plans: PlanReader,
  ) {}

  // ---------------------------------------------------------------- чтение

  async one(actor: Actor, id: string): Promise<AppointmentViewDto> {
    const [a] = await this.reader.byIds(actor, [id]);
    if (!a) throw notFound('Визит не найден.');
    return a;
  }

  cancelRequests(actor: Actor): Promise<AppointmentViewDto[]> {
    return this.reader.cancelRequests(actor);
  }

  /** Все визиты пациента, свежие сверху. */
  async ofPatient(actor: Actor, patientId: string): Promise<AppointmentViewDto[]> {
    await this.patients.row(this.db, actor, patientId);
    await this.cards.logView(actor, patientId);
    return (await this.reader.ofPatient(actor, patientId)).reverse();
  }

  // ---------------------------------------------------------------- запись

  async create(actor: Actor, input: NewAppointmentDto): Promise<AppointmentViewDto> {
    if (input.planId) this.require(actor, 'plan.view');
    return this.one(actor, await this.booking(actor, (trx) => this.insert(trx, actor, input)));
  }

  private async insert(trx: Trx, actor: Author, input: NewAppointmentDto, check?: PatientCheck): Promise<string> {
    await this.shifts.hold(trx, actor.clinicId);
    const slot = await this.slot(trx, actor, input);
    await this.patients.row(trx, actor, input.patientId, true);
    await check?.(trx, slot);
    if (input.waitlistId) await this.waitlist.lockForBooking(trx, actor, input.waitlistId, input.patientId);
    if (input.planId) await this.plans.assertOpen(trx, actor.clinicId, input.patientId, input.planId);
    // Позиция плана остаётся в силе, даже если услугу потом убрали в архив.
    else await this.pricelist.quote(trx, actor.clinicId, input.serviceIds);
    await this.assertLength(trx, actor, input.durationMin, input.serviceIds);
    const { id } = await trx
      .insertInto('appointment')
      .values({
        clinic_id: actor.clinicId,
        patient_id: input.patientId,
        doctor_id: slot.doctorId,
        room_id: input.roomId,
        period: range(slot.start, slot.end),
        title: input.title,
        source_id: await this.directories.leadSourceId(trx, input.source),
        plan_id: input.planId,
        created_by: actor.userId,
        ...fresh(actor, slot.start),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx.insertInto('appointment_service').values(input.serviceIds.map((service_id, position) => ({ appointment_id: id, service_id, position }))).execute();
    await trx
      .insertInto('appointment_history')
      .values({ appointment_id: id, changed_by: actor.userId, action: 'create', new_period: range(slot.start, slot.end), new_status: fresh(actor, slot.start).status, new_doctor_id: slot.doctorId, new_room_id: input.roomId, channel: channelOf(actor) })
      .execute();
    if (input.waitlistId) await this.waitlist.close(trx, input.waitlistId, id);
    if (!input.complaint?.text) await this.cards.attachComplaint(trx, input.patientId, id);
    // Дальше только журнал действий: insertComplaint пишет в него сам.
    else await this.cards.insertComplaint(trx, actor, input.patientId, input.complaint.text, id);
    await this.log(trx, actor, id, input.patientId, 'create', `визит создан: ${await this.when(trx, actor, slot.start)}`);
    return id;
  }

  reschedule(actor: Actor, id: string, input: RescheduleDto): Promise<void> {
    return this.booking(actor, async (trx) => {
      await this.shifts.hold(trx, actor.clinicId);
      const a = await this.lock(trx, actor, id);
      this.assertVersion(a, input.version);
      await this.move(trx, actor, a, input, await this.directories.cancelReasonId(trx, input.reason, 'reschedule'));
    });
  }

  private async move(trx: Trx, actor: Author, a: Visit, input: Omit<RescheduleDto, 'reason'>, reasonId: string, check?: PatientCheck): Promise<void> {
    const { id } = a;
    if (!MOVABLE.includes(a.status)) throw new ApiException('INVALID_STATUS', `Визит в статусе «${STATUS_LABEL[a.status]}» перенести нельзя.`);
    await this.assertLength(trx, actor, input.durationMin, a.serviceIds, (a.end.getTime() - a.start.getTime()) / 60_000);
    const slot = await this.slot(trx, actor, input, a);
    if (check) {
      await this.patients.row(trx, actor, a.patientId, true);
      await check(trx, slot);
    }
    const moved = slot.start.getTime() !== a.start.getTime();
    // Пациент подтверждал прежнее время и просил отменить его же: к новому это не относится.
    const next = moved ? fresh(actor, slot.start) : null;
    const status = next?.status ?? a.status;
    await trx
      .updateTable('appointment')
      .set({
        room_id: input.roomId,
        doctor_id: slot.doctorId,
        period: range(slot.start, slot.end),
        status,
        ...(next && { confirmed_at: next.confirmed_at, confirmed_by: null, cancel_requested_at: null }),
        version: a.version + 1,
        updated_at: now,
      })
      .where('id', '=', id)
      .execute();
    await trx
      .insertInto('appointment_history')
      .values({
        appointment_id: id,
        changed_by: actor.userId,
        action: 'move',
        old_period: range(a.start, a.end),
        new_period: range(slot.start, slot.end),
        old_status: a.status,
        new_status: status,
        old_doctor_id: a.doctorId,
        new_doctor_id: slot.doctorId,
        old_room_id: a.roomId,
        new_room_id: input.roomId,
        cancel_reason_id: reasonId,
        channel: channelOf(actor),
      })
      .execute();
    await this.log(trx, actor, id, a.patientId, 'update', `визит перенесён: ${await this.when(trx, actor, a.start)} → ${await this.when(trx, actor, slot.start)}`);
  }

  // ------------------------------------------- сам пациент, кабинет на сайте

  /** ЛК-03. check выполняется под блокировкой пациента: два окна браузера не обойдут предел записей. */
  createByPatient(by: Visitor, input: NewAppointmentDto, check: PatientCheck): Promise<string> {
    return this.booking(by, (trx) => this.insert(trx, by, input, check));
  }

  /** ЛК-04. allow решает, его ли это визит и можно ли его ещё перенести. */
  rescheduleByPatient(by: Visitor, id: string, input: Omit<RescheduleDto, 'reason'>, allow: (a: Visit) => void, check: PatientCheck): Promise<void> {
    return this.booking(by, async (trx) => {
      await this.shifts.hold(trx, by.clinicId);
      const a = await this.lock(trx, by, id);
      allow(a);
      this.assertVersion(a, input.version, by);
      await this.move(trx, by, a, input, await this.directories.patientRequestReasonId(trx), check);
    });
  }

  /** ЛК-06. Он же отзывает просьбу об отмене. */
  confirmByPatient(by: Visitor, id: string, version: number, allow: (a: Visit) => void): Promise<void> {
    return this.db.transaction().execute(async (trx) => {
      const a = await this.lock(trx, by, id);
      allow(a);
      this.assertVersion(a, version, by);
      await this.step(trx, by, a, 'confirmed', { confirmed_at: now, confirmed_by: null, cancel_requested_at: null });
      await this.log(trx, by, id, a.patientId, 'update', `${a.cancelRequested ? 'пациент отозвал просьбу об отмене' : 'пациент подтвердил визит'} ${WHERE[by.channel]}`);
    });
  }

  /** ЛК-05. Время держится, пока решение не примет сотрудник (resolveCancelRequest). */
  requestCancelByPatient(by: Visitor, id: string, version: number, allow: (a: Visit) => void): Promise<void> {
    return this.db.transaction().execute(async (trx) => {
      const a = await this.lock(trx, by, id);
      allow(a);
      this.assertVersion(a, version, by);
      await this.step(trx, by, a, a.status, { cancel_requested_at: now });
      await this.log(trx, by, id, a.patientId, 'update', `пациент попросил отменить визит ${WHERE[by.channel]}`);
    });
  }

  // --------------------------------------------------------------- статусы

  setStatus(actor: Actor, id: string, input: SetStatusDto): Promise<void> {
    const { to } = input;
    if (to === 'in_chair') throw new ApiException('USE_START_VISIT', '«В кресле» ставится кнопкой «Начать приём».');
    if (to === 'completed') throw new ApiException('USE_CLOSE_ENCOUNTER', '«Завершён» ставится закрытием приёма.');
    // Возврат ошибочной отметки идёт тоже в «Записан», но с правом того, кто её ставит: какой это случай, видно только по визиту.
    if (to !== 'booked') this.require(actor, STATUS_PERMISSION[to]);
    if (input.waitlist) {
      if (to !== 'cancelled') throw invalid('В лист ожидания вносят только при отмене визита.');
      this.require(actor, 'appointment.create');
    }
    return this.booking(actor, async (trx) => {
      if (input.waitlist) await this.shifts.hold(trx, actor.clinicId);
      const a = await this.lock(trx, actor, id);
      const undo = to === 'booked' && UNDOABLE.includes(a.status);
      if (to === 'booked') this.require(actor, undo ? 'appointment.arrive' : STATUS_PERMISSION.booked);
      this.assertVersion(a, input.version);
      this.assertStep(a, to);
      if (undo) return this.undoArrival(trx, actor, a);
      const started = a.start.getTime() <= Date.now();
      if ((to === 'confirmed' || to === 'booked') && started) throw new ApiException('INVALID_STATUS', 'Время визита уже наступило: отметьте «Пришёл» или «Не пришёл».');
      if (to === 'no_show' && !started) throw new ApiException('INVALID_STATUS', 'Время визита ещё не наступило: «Не пришёл» отмечают после его начала.');
      if (to === 'cancelled') {
        if (!input.reason) throw invalid('Укажите причину отмены.');
        await this.cancel(trx, actor, a, await this.directories.cancelReasonId(trx, input.reason, 'cancel'), input.waitlist);
        return;
      }
      if (to === 'no_show') await this.cards.releaseComplaints(trx, id);
      await this.step(trx, actor, a, to, {
        cancel_requested_at: null,
        ...(to === 'confirmed' && { confirmed_at: now, confirmed_by: actor.userId }),
        ...(to === 'booked' && { confirmed_at: null, confirmed_by: null }),
        ...(to === 'arrived' && { arrived_at: now }),
      });
      await this.log(trx, actor, id, a.patientId, 'update', `статус визита: ${STATUS_LABEL[a.status]} → ${STATUS_LABEL[to]}`);
    }, 'Время визита уже отдали другому пациенту. Запишите пациента заново.');
  }

  /** Отметили не того пациента: визит возвращается к состоянию до отметки, подтверждение сохраняется. */
  private async undoArrival(trx: Trx, actor: Actor, a: Visit): Promise<void> {
    const { timezone, today } = await this.roster.clock(trx, actor.clinicId);
    if (new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(a.start) !== today) throw new ApiException('INVALID_STATUS', 'Вернуть отметку можно только в день визита.');
    const { confirmed_at } = await trx.selectFrom('appointment').select('confirmed_at').where('id', '=', a.id).executeTakeFirstOrThrow();
    const to = confirmed_at ? 'confirmed' : 'booked';
    await this.step(trx, actor, a, to, { arrived_at: null });
    if (a.status === 'no_show') await this.cards.attachComplaint(trx, a.patientId, a.id);
    await this.log(trx, actor, a.id, a.patientId, 'update', `отметка «${STATUS_LABEL[a.status]}» снята, статус визита: ${STATUS_LABEL[to]}`);
  }

  /** Пациент ответил на напоминание «отменить». Сотрудник созвонился и решил: отменить или пациент придёт. */
  resolveCancelRequest(actor: Actor, id: string, accept: boolean): Promise<void> {
    return this.db.transaction().execute(async (trx) => {
      const a = await this.lock(trx, actor, id);
      if (!a.cancelRequested) throw new ApiException('INVALID_STATUS', 'Запрос на отмену уже обработан.');
      if (accept) return this.cancel(trx, actor, a, await this.directories.patientRequestReasonId(trx));
      // «Пациент придёт» — это и есть подтверждение, второй раз звонить не нужно. После начала визита подтверждать уже нечего.
      const confirm = a.start.getTime() > Date.now();
      await this.step(trx, actor, a, confirm ? 'confirmed' : a.status, { cancel_requested_at: null, ...(confirm && { confirmed_at: now, confirmed_by: actor.userId }) });
      await this.log(trx, actor, id, a.patientId, 'update', 'запрос на отмену закрыт: пациент придёт');
    });
  }

  /**
   * НПМ-03: пациент сам ответил на напоминание. «Приду» подтверждает визит и снимает его же просьбу об отмене.
   * «Отменить» только просит: время держится, пока сотрудник не созвонится. Визит проверяет и блокирует вызывающий.
   */
  async patientAnswer(trx: Trx, clinicId: string, id: string, coming: boolean, channel: 'sms'): Promise<void> {
    const a = await this.lock(trx, { clinicId }, id);
    // Повторный ответ и ответ после звонка администратора ничего не меняют.
    if (coming ? a.status === 'confirmed' && !a.cancelRequested : a.cancelRequested) return;
    const confirm = coming && a.status === 'booked';
    await this.step(trx, { userId: null, channel }, a, confirm ? 'confirmed' : a.status, {
      cancel_requested_at: coming ? null : now,
      ...(confirm && { confirmed_at: now, confirmed_by: null }),
    });
    await this.audit.write(trx, {}, { action: 'update', entity: 'appointment', entityId: id, patientId: a.patientId, summary: coming ? 'пациент ответил на напоминание: придёт' : 'пациент ответил на напоминание: просит отменить' });
  }

  /** Замечание 7: оператор озвучил пациенту обязательный текст. */
  acknowledgeScript(actor: Actor, id: string, version: number): Promise<void> {
    return this.db.transaction().execute(async (trx) => {
      const a = await this.lock(trx, actor, id);
      if (!(await trx.selectFrom('booking_script').select('version').where('version', '=', version).executeTakeFirst())) throw notFound('Такого текста нет. Обновите экран.');
      await this.log(trx, actor, id, a.patientId, 'script_ack', `текст для пациента озвучен, редакция ${version}`);
    });
  }

  // ------------------------------------------------------- табло в холле

  /** ТБЛ-03. Пригласить в кабинет или повторить сигнал: called_seq растёт вместе с версией визита. */
  invite(actor: Actor, id: string, version: number): Promise<void> {
    return this.db.transaction().execute(async (trx) => {
      // Кабинет блокируем до визитов: два приглашения в него идут по очереди, а не ждут друг друга.
      await trx
        .selectFrom('room')
        .select('id')
        .where('id', '=', (eb) => eb.selectFrom('appointment').select('room_id').where('id', '=', id).where('clinic_id', '=', actor.clinicId))
        .forNoKeyUpdate()
        .execute();
      const a = await this.lockInvitable(trx, actor, id, version);
      const { today } = await this.roster.clock(trx, actor.clinicId);
      const [day] = await clinicDays(trx, actor.clinicId, today, today);
      if (a.start < day!.start || a.start >= day!.end) throw new ApiException('INVALID_STATUS', 'Пригласить можно только в день визита.');
      if (!(await this.patients.briefs(actor, [a.patientId], trx)).get(a.patientId)?.adminDocsReady) {
        throw new ApiException('DOCS_NOT_READY', 'Сначала администратор оформляет договор и согласие на ПДн.');
      }
      const busy = await trx
        .selectFrom('appointment')
        .select('id')
        .where('room_id', '=', a.roomId)
        .where('status', '=', 'in_chair')
        .where(sql<boolean>`lower(period) >= ${day!.start} AND lower(period) < ${day!.end}`)
        .limit(1)
        .executeTakeFirst();
      if (busy) throw new ApiException('ROOM_BUSY', 'В кабинете ещё идёт приём. Закройте его, затем приглашайте следующего пациента.');
      await trx
        .updateTable('appointment')
        .set({ called_at: null, called_seq: null, version: sql`version + 1`, updated_at: now })
        .where('room_id', '=', a.roomId)
        .where('id', '<>', id)
        .where('called_at', 'is not', null)
        .execute();
      await trx
        .updateTable('appointment')
        .set({ called_at: now, called_seq: a.version + 1, version: a.version + 1, updated_at: now })
        .where('id', '=', id)
        .execute();
      await this.log(trx, actor, id, a.patientId, 'update', 'пациент приглашён в кабинет через табло');
    });
  }

  cancelInvite(actor: Actor, id: string, version: number): Promise<void> {
    return this.db.transaction().execute(async (trx) => {
      const a = await this.lockInvitable(trx, actor, id, version);
      await trx.updateTable('appointment').set({ called_at: null, called_seq: null, version: a.version + 1, updated_at: now }).where('id', '=', id).execute();
      await this.log(trx, actor, id, a.patientId, 'update', 'приглашение снято с табло');
    });
  }

  private async lockInvitable(trx: Trx, actor: Actor, id: string, version: number): Promise<Visit> {
    const a = await this.lock(trx, actor, id);
    this.assertVersion(a, version);
    if (!can(actor, 'appointment.arrive')) {
      this.require(actor, 'appointment.start');
      if (a.doctorId !== actor.doctorId) throw new ApiException('NOT_TREATING_DOCTOR', 'Это приём другого врача.', HttpStatus.FORBIDDEN);
    }
    if (a.status !== 'arrived') throw new ApiException('INVALID_STATUS', `Пригласить можно пациента в статусе «${STATUS_LABEL.arrived}».`);
    return a;
  }

  // ------------------------------------------------ для блока «План и приём»

  /** Визит своей клиники, заблокированный до конца транзакции. */
  async lock(trx: Trx, actor: ClinicScope, id: string): Promise<Visit> {
    const a = await trx
      .selectFrom('appointment as a')
      .select(['a.id', 'a.patient_id', 'a.doctor_id', 'a.room_id', 'a.status', 'a.version', 'a.plan_id', 'a.cancel_requested_at'])
      .select([sql<Date>`lower(a.period)`.as('start'), sql<Date>`upper(a.period)`.as('end')])
      .where('a.id', '=', id)
      .where('a.clinic_id', '=', actor.clinicId)
      .forUpdate()
      .executeTakeFirst();
    if (!a) throw notFound('Визит не найден.');
    const services = await trx.selectFrom('appointment_service').select('service_id').where('appointment_id', '=', id).orderBy('position').execute();
    return {
      id,
      patientId: a.patient_id,
      doctorId: a.doctor_id,
      roomId: a.room_id,
      status: a.status,
      version: a.version,
      planId: a.plan_id,
      serviceIds: services.map((s) => s.service_id),
      start: a.start,
      end: a.end,
      cancelRequested: a.cancel_requested_at !== null,
    };
  }

  /** «Начать приём»: пришёл → в кресле. Права, документы, план и запись в журнал действий — на вызывающем. */
  async start(trx: Trx, actor: Actor, id: string, planId: string): Promise<void> {
    const a = await this.lock(trx, actor, id);
    if (a.status !== 'arrived') throw new ApiException('INVALID_STATUS', 'Начать приём можно только после отметки «Пришёл».');
    await this.step(trx, actor, a, 'in_chair', { started_at: now, plan_id: planId });
  }

  /** Приём закрыт: в кресле → завершён. Запись в журнал действий — на вызывающем. */
  async complete(trx: Trx, actor: Actor, id: string): Promise<void> {
    const a = await this.lock(trx, actor, id);
    this.assertStep(a, 'completed');
    await this.step(trx, actor, a, 'completed', { closed_at: now });
  }

  /** Готовые визиты для экрана приёма, по времени начала. */
  views(actor: Actor, ids: string[], db?: Db): Promise<AppointmentViewDto[]> {
    return this.reader.byIds(actor, ids, db);
  }

  // ------------------------------------------------------------- внутреннее

  /**
   * РАС-04 окончательно решает БД: вторая из двух одновременных записей получает понятный отказ.
   * Записи одной клиники идут по очереди: иначе вставки на одно время ждут друг друга,
   * и PostgreSQL прерывает их взаимной блокировкой, без внятной причины для оператора.
   */
  private async booking<T>(actor: ClinicScope, fn: (trx: Trx) => Promise<T>, taken = 'Это время только что заняли. Выберите другое.'): Promise<T> {
    try {
      return await this.db.transaction().execute(async (trx) => {
        await sql`SELECT pg_advisory_xact_lock(hashtext('booking'), hashtext(${actor.clinicId}))`.execute(trx);
        return fn(trx);
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23P01') throw new ApiException('APPOINTMENT_OVERLAP', taken);
      throw e;
    }
  }

  /** Решение 28.12: визит короче, чем в прейскуранте, можно, длиннее нельзя. При переносе уже назначенное время не урезаем. */
  private async assertLength(trx: Trx, actor: ClinicScope, minutes: number, serviceIds: string[], currentMin = 0): Promise<void> {
    const total = await this.pricelist.minutes(trx, actor.clinicId, serviceIds);
    // Ноль — услуга делается внутри визита, своей длительности у неё нет.
    const limit = Math.max(total, currentMin);
    if (total > 0 && minutes > limit) throw invalid(`Не дольше ${limit} мин: больше услуга в прейскуранте не занимает.`);
  }

  /** Врач по смене и проверка времени: те же отказы, что показывает экран записи до отправки. */
  private async slot(trx: Trx, actor: ClinicScope, input: { roomId: string; start: string; durationMin: number }, moving?: Visit): Promise<{ doctorId: string; start: Date; end: Date }> {
    const { clinicId } = actor;
    const start = new Date(input.start);
    const end = new Date(start.getTime() + input.durationMin * 60_000);
    if (start.getTime() % (5 * 60_000) !== 0 || input.durationMin % 5 !== 0) throw invalid('Время и длительность визита кратны 5 минутам.');
    const { timezone, today } = await this.roster.clock(trx, clinicId);
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(start);
    const hhmm = (d: Date) => new Intl.DateTimeFormat('ru-RU', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }).format(d);
    // Сегодняшнее прошедшее время разрешено: пациента без записи вносят, когда он уже сидит в клинике.
    if (date < today) throw new ApiException('PAST_DATE', 'Этот день уже прошёл. Выберите сегодняшний или будущий.');

    const doctorId = await this.shifts.doctorInRoom(trx, clinicId, input.roomId, start.toISOString(), end.toISOString());
    if (!doctorId) {
      const shift = (await this.shifts.list(clinicId, date, date, trx)).find((s) => s.roomId === input.roomId && new Date(s.start) <= start && start < new Date(s.end));
      if (!shift) throw new ApiException('NO_SHIFT', 'В это время в кабинете нет смены врача.');
      throw new ApiException('AFTER_SHIFT_END', `Визит заканчивается в ${hhmm(end)}, а смена врача — в ${hhmm(new Date(shift.end))}.`);
    }
    const [day] = await clinicDays(trx, clinicId, date, date);
    const { breakStart, breakEnd } = day!;
    if (breakStart && breakEnd && start < breakEnd && breakStart < end) throw new ApiException('ROOM_BLOCKED', `${BREAK_REASON}: ${hhmm(breakStart)}–${hhmm(breakEnd)}.`);

    const clash = await trx
      .selectFrom('appointment')
      .select(['room_id', sql<Date>`lower(period)`.as('start')])
      .where((eb) => eb.or([eb('room_id', '=', input.roomId), eb('doctor_id', '=', doctorId)]))
      .where('status', 'not in', ['cancelled', 'no_show'])
      .where(sql<boolean>`period && ${range(start, end)}`)
      .$if(Boolean(moving), (q) => q.where('id', '<>', moving!.id))
      .orderBy(sql`lower(period)`)
      .executeTakeFirst();
    if (clash) {
      const where = clash.room_id === input.roomId ? 'в этом кабинете' : 'у этого врача';
      throw new ApiException('APPOINTMENT_OVERLAP', `${input.durationMin} минут не помещаются: в ${hhmm(clash.start)} ${where} уже есть визит.`);
    }
    return { doctorId, start, end };
  }

  private async cancel(trx: Trx, actor: Actor, a: Visit, reasonId: string, waitlist?: SetStatusDto['waitlist']): Promise<void> {
    if (waitlist) {
      await this.patients.row(trx, actor, a.patientId, true);
      await this.waitlist.addCancelled(trx, actor, a, waitlist);
    }
    // Жалоба остаётся с пациентом: закроется приёмом, на который его запишут.
    await this.cards.releaseComplaints(trx, a.id);
    await this.step(trx, actor, a, 'cancelled', { cancelled_at: now, cancelled_by: actor.userId, cancel_reason_id: reasonId, cancel_requested_at: null }, reasonId);
    // Причину в общий журнал не пишем: «Болезнь пациента» — сведение о здоровье, она видна в самом визите.
    await this.log(trx, actor, a.id, a.patientId, 'update', `визит отменён${waitlist ? ', пациент внесён в лист ожидания' : ''}`);
  }

  private async step(trx: Trx, by: Author | { userId: null; channel: string }, a: Visit, to: AppointmentStatus, set: Record<string, unknown>, reasonId?: string): Promise<void> {
    await trx.updateTable('appointment').set({ called_at: null, called_seq: null, ...set, status: to, version: a.version + 1, updated_at: now }).where('id', '=', a.id).execute();
    await trx
      .insertInto('appointment_history')
      .values({ appointment_id: a.id, changed_by: by.userId, action: to === 'cancelled' ? 'cancel' : 'status', old_status: a.status, new_status: to, cancel_reason_id: reasonId, channel: 'channel' in by ? by.channel : channelOf(by) })
      .execute();
  }

  private assertVersion(a: Visit, version: number, by?: Visitor): void {
    if (a.version !== version) throw new ApiException('VERSION_CONFLICT', `${by ? 'Клиника только что изменила эту запись' : 'Запись уже изменил другой сотрудник'}. Проверьте её и повторите.`);
  }

  private assertStep(a: Visit, to: AppointmentStatus): void {
    if (!FROM[to].includes(a.status)) throw new ApiException('INVALID_STATUS', `Визит уже в статусе «${STATUS_LABEL[a.status]}».`);
  }

  private require(actor: Actor, permission: Permission): void {
    if (!can(actor, permission)) throw new ApiException('PERMISSION_DENIED', 'Недостаточно прав для этого действия.', HttpStatus.FORBIDDEN);
  }

  private async when(trx: Trx, actor: ClinicScope, at: Date): Promise<string> {
    const { timezone } = await this.roster.clock(trx, actor.clinicId);
    return localDateTime(at, timezone);
  }

  private log(trx: Trx, actor: Author, id: string, patientId: string, action: string, summary: string): Promise<void> {
    return this.audit.write(trx, actor, { action, entity: 'appointment', entityId: id, patientId, summary });
  }
}
