import { HttpStatus, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { clinicToday } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { ClinicScope, PatientChannel } from '../auth/actor';
import { PatientReader } from '../patients/patient-reader';
import { PatientsService } from '../patients/patients.service';
import { DirectoriesService } from '../pricelist/directories.service';
import { PricelistService, type ServiceQuote } from '../pricelist/pricelist.service';
import { AppointmentsService, type PatientCheck, type Visit } from '../schedule/appointments.service';
import type { FreeSlotDto } from '../schedule/schedule.dto';
import { ScheduleService } from '../schedule/schedule.service';
import { type PatientVisit, VisitsReader } from '../schedule/visits.reader';
import { StaffService } from '../staff/staff.service';
import type { BookDto, CabinetDayDto, CabinetInfoDto, CabinetPersonDto, CabinetSessionDto, CabinetSlotDto, CabinetVisitDto, MoveDto, NewPersonDto, SlotsQueryDto } from './cabinet.dto';
import { CabinetAuthService, type PatientSession } from './cabinet-auth.service';
import { HORIZON_DAYS, holdsSlot, IDENTIFY_PER_PHONE_DAY, IDENTIFY_PER_SESSION, isUpcoming, MAX_UPCOMING, MOVE_LEAD_MIN, NEW_PEOPLE_PER_PHONE_DAY, OFFERS, type OfferRule, offeredSlots, visitView } from './cabinet.rules';

/** Названия из справочника источников. */
const SOURCE: Record<PatientChannel, string> = { site: 'Сайт', mobile: 'Мобильное приложение' };
const NO_OFFER = 'На эту услугу онлайн-запись закрыта.';
const NO_VISIT = 'Запись не найдена.';
/** Служебные отказы записи пациенту не показываем: в них кабинеты и смены. Для него время просто занято. */
const SLOT_GONE = new Set(['APPOINTMENT_OVERLAP', 'NO_SHIFT', 'AFTER_SHIFT_END', 'ROOM_BLOCKED', 'PAST_DATE']);
const taken = () => new ApiException('APPOINTMENT_OVERLAP', 'Это время только что заняли. Выберите другое.');
const callUs = (message: string) => new ApiException('TOO_MANY', `${message} Позвоните в клинику, администратор вас запишет.`, HttpStatus.TOO_MANY_REQUESTS);

const dayAfter = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);

/** Кабинет пациента (ЛК). Кто пациент, сервер знает из сеанса, а не из запроса. */
@Injectable()
export class CabinetService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly auth: CabinetAuthService,
    private readonly patients: PatientReader,
    private readonly cards: PatientsService,
    private readonly directories: DirectoriesService,
    private readonly pricelist: PricelistService,
    private readonly schedule: ScheduleService,
    private readonly appointments: AppointmentsService,
    private readonly visits: VisitsReader,
    private readonly staff: StaffService,
  ) {}

  async info(): Promise<CabinetInfoDto> {
    const clinic = await this.auth.clinic();
    const scope = { clinicId: clinic.id };
    const [doctors, offers] = await Promise.all([this.staff.doctors(scope), this.offers(scope)]);
    return {
      now: new Date().toISOString(),
      clinicPhone: clinic.phone ?? '',
      clinicAddress: clinic.address,
      // Уволенные остаются: их имена нужны в истории визитов.
      doctors: doctors.map(({ id, fullName, specialty, practiceSince, bio }) => ({ id, fullName, specialty, practiceSince, bio })),
      offers: offers.map(({ rule, service }) => ({ id: rule.code, title: rule.title, hint: rule.hint, urgent: rule.urgent, durationMin: service.minutes, priceKop: service.priceKop })),
      testMode: this.auth.testMode,
      minAppVersion: process.env.APP_MIN_VERSION || undefined,
    };
  }

  // ---------------------------------------------------------------- пациенты

  async session(s: PatientSession): Promise<CabinetSessionDto> {
    return { phone: s.phone, people: await this.people(s, s.people) };
  }

  /** Сотрудников в журнале видно по имени, а здесь важно, чья карточка открылась по телефону и дате рождения. */
  async identify(s: PatientSession, birthDate: string): Promise<{ found: boolean }> {
    return this.db.transaction().execute(async (trx) => {
      await this.lockPhone(trx, s);
      const n = await trx
        .selectFrom('cabinet_session')
        .select([sql<number>`coalesce(sum(failed_identify), 0)::int`.as('day'), sql<number>`coalesce(sum(failed_identify) FILTER (WHERE id = ${s.sessionId}), 0)::int`.as('session')])
        .where('clinic_id', '=', s.clinicId)
        .where('phone', '=', s.phone)
        .where('created_at', '>', sql<Date>`now() - interval '1 day'`)
        .executeTakeFirstOrThrow();
      if (n.session >= IDENTIFY_PER_SESSION || n.day >= IDENTIFY_PER_PHONE_DAY) throw callUs('Слишком много попыток.');
      const ids = (await this.patients.idsByPhone(trx, s, s.phone, birthDate)).filter((id) => !s.people.includes(id));
      // Близнецы с одним телефоном: по дате рождения их не различить.
      if (ids.length !== 1) {
        await trx.updateTable('cabinet_session').set({ failed_identify: sql`failed_identify + 1` }).where('id', '=', s.sessionId).execute();
        return { found: false };
      }
      await this.attach(trx, s, ids[0]!, false);
      await this.audit.write(trx, s, { action: 'login', entity: 'patient', entityId: ids[0], patientId: ids[0], summary: `пациент открыл свои записи ${s.channel === 'mobile' ? 'в приложении' : 'на сайте'}` });
      return { found: true };
    });
  }

  async addPerson(s: PatientSession, input: NewPersonDto): Promise<CabinetPersonDto> {
    const id = await this.db.transaction().execute(async (trx) => {
      await this.lockPhone(trx, s);
      const { n } = await trx
        .selectFrom('cabinet_session_person as p')
        .innerJoin('cabinet_session as c', 'c.id', 'p.session_id')
        .select(sql<number>`count(*)`.as('n'))
        .where('c.clinic_id', '=', s.clinicId)
        .where('c.phone', '=', s.phone)
        .where('p.is_new', '=', true)
        .where('p.added_at', '>', sql<Date>`now() - interval '1 day'`)
        .executeTakeFirstOrThrow();
      if (n >= NEW_PEOPLE_PER_PHONE_DAY) throw callUs('С одного номера заведено слишком много карточек.');
      const child = input.birthDate > adultBorn(await clinicToday(trx, s.clinicId));
      if (child && !input.representative) throw invalid('Укажите ФИО родителя или законного представителя.');
      const { id, isNew } = await this.cards.createByPatient(trx, s, {
        ...input,
        phone: s.phone,
        representative: child ? input.representative : undefined,
        sourceId: await this.directories.leadSourceId(trx, SOURCE[s.channel]),
      });
      await this.attach(trx, s, id, isNew);
      return id;
    });
    return (await this.people(s, [id]))[0]!;
  }

  // ------------------------------------------------------------------ визиты

  async visitsOf(s: PatientSession, personId: string): Promise<CabinetVisitDto[]> {
    this.own(s, personId, 'Пациент не найден.');
    const now = Date.now();
    return (await this.visits.ofPatients(this.db, s.clinicId, [personId])).map((a) => visitView(a, now));
  }

  async slots(s: PatientSession, q: SlotsQueryDto): Promise<CabinetDayDto[]> {
    const days = await this.freeFor(s, q);
    return days.map((d) => ({ date: d.date, slots: d.slots.map(({ start, doctorId }) => ({ start, doctorId })) }));
  }

  async book(s: PatientSession, personId: string, input: BookDto): Promise<CabinetVisitDto> {
    this.own(s, personId, 'Пациент не найден.');
    const { rule, service } = await this.offer(s, input.offerId);
    if (rule.urgent && !input.complaint) throw invalid('Опишите, что беспокоит: врач подготовится к приёму.');
    const slot = this.pick(await this.freeFor(s, { personId, offerId: input.offerId }), input.slot);
    const id = await this.asPatient(
      this.appointments.createByPatient(
        s,
        {
          patientId: personId,
          roomId: slot.roomId,
          start: slot.start,
          durationMin: service.minutes,
          serviceIds: [service.id],
          title: rule.urgent ? 'Острая боль, осмотр' : service.name,
          source: SOURCE[s.channel],
          complaint: input.complaint ? { text: input.complaint } : undefined,
        },
        async (trx, at) => {
          const own = await this.visits.ofPatients(trx, s.clinicId, [personId]);
          if (own.filter((a) => isUpcoming(a, Date.now())).length >= MAX_UPCOMING) {
            throw new ApiException('TOO_MANY_VISITS', `Онлайн можно держать не больше ${MAX_UPCOMING} записей. Перенесите имеющуюся или позвоните в клинику.`);
          }
          this.noOverlap(own, at);
        },
      ),
    );
    return (await this.visitsOf(s, personId)).find((a) => a.id === id)!;
  }

  async move(s: PatientSession, id: string, { slot, version }: MoveDto): Promise<void> {
    const a = await this.visit(s, id);
    this.assertMovable(a);
    const to = this.pick(await this.freeFor(s, { visitId: id }), slot);
    const check: PatientCheck = async (trx, at) => this.noOverlap(await this.visits.ofPatients(trx, s.clinicId, [a.patientId]), at, id);
    await this.asPatient(
      this.appointments.rescheduleByPatient(
        s,
        id,
        { roomId: to.roomId, start: to.start, durationMin: (a.end.getTime() - a.start.getTime()) / 60_000, version },
        (fresh) => {
          this.own(s, fresh.patientId, NO_VISIT);
          this.assertMovable(fresh);
        },
        check,
      ),
    );
  }

  confirm(s: PatientSession, id: string, version: number): Promise<void> {
    return this.appointments.confirmByPatient(s, id, version, (a) => {
      this.own(s, a.patientId, NO_VISIT);
      if (!viewOf(a).open) throw new ApiException('INVALID_STATUS', 'Подтвердить эту запись уже нельзя.');
    });
  }

  requestCancel(s: PatientSession, id: string, version: number): Promise<void> {
    return this.appointments.requestCancelByPatient(s, id, version, (a) => {
      this.own(s, a.patientId, NO_VISIT);
      if (!viewOf(a).canCancel) throw new ApiException('INVALID_STATUS', 'Эту запись уже нельзя отменить.');
    });
  }

  // -------------------------------------------------------------- внутреннее

  /** Чужое неотличимо от несуществующего. */
  private own(s: PatientSession, patientId: string, message: string): void {
    if (!s.people.includes(patientId)) throw notFound(message);
  }

  private async visit(s: PatientSession, id: string): Promise<PatientVisit> {
    const a = (await this.visits.ofPatients(this.db, s.clinicId, s.people)).find((x) => x.id === id);
    if (!a) throw notFound(NO_VISIT);
    return a;
  }

  private assertMovable(a: PatientVisit | Visit): void {
    const v = viewOf(a);
    if (!v.canMove) throw new ApiException('TOO_LATE', v.open ? `До визита меньше ${MOVE_LEAD_MIN / 60} часов. Чтобы перенести его, позвоните в клинику.` : 'Эту запись уже нельзя перенести.');
  }

  private noOverlap(own: PatientVisit[], at: { start: Date; end: Date }, exceptId?: string): void {
    if (own.some((a) => a.id !== exceptId && holdsSlot(a) && a.start < at.end && at.start < a.end)) throw new ApiException('SELF_OVERLAP', 'На это время вы уже записаны. Выберите другое.');
  }

  private async offers(scope: ClinicScope): Promise<{ rule: OfferRule; service: ServiceQuote }[]> {
    const rows = await this.db
      .selectFrom('cabinet_offer as o')
      .innerJoin('service as x', 'x.id', 'o.service_id')
      .select(['o.code', 'o.service_id'])
      .where('o.clinic_id', '=', scope.clinicId)
      .where('x.is_active', '=', true)
      .where('x.default_minutes', '>', 0)
      .execute();
    const quotes = new Map((await this.pricelist.quote(this.db as Trx, scope.clinicId, [...new Set(rows.map((r) => r.service_id))])).map((q) => [q.id, q]));
    return OFFERS.flatMap((rule) => {
      const row = rows.find((r) => r.code === rule.code);
      return row ? [{ rule, service: quotes.get(row.service_id)! }] : [];
    });
  }

  private async offer(scope: ClinicScope, code: string | undefined) {
    const o = (await this.offers(scope)).find((x) => x.rule.code === code);
    if (!o) throw notFound(NO_OFFER);
    return o;
  }

  /** Время, которое предлагаем пациенту, вместе с кабинетом: сам кабинет наружу не отдаём. */
  private async freeFor(s: PatientSession, q: SlotsQueryDto): Promise<{ date: string; slots: FreeSlotDto[] }[]> {
    const today = await clinicToday(this.db as Trx, s.clinicId);
    const period = { from: today, to: dayAfter(today, HORIZON_DAYS) };
    const now = Date.now();
    if (q.visitId) {
      const a = await this.visit(s, q.visitId);
      // Лечение продолжает тот же врач, поэтому при переносе врач не меняется.
      const days = await this.schedule.free(s, { ...period, durationMin: (a.end.getTime() - a.start.getTime()) / 60_000, doctorId: a.doctorId, movingId: a.id });
      // Срок следующего этапа назначил врач: раньше него нельзя.
      const notBefore = a.planId ? await clinicToday(this.db as Trx, s.clinicId, a.start) : today;
      return offered(days.filter((d) => d.date >= notBefore), now);
    }
    if (!q.personId) throw invalid('Выберите пациента.');
    this.own(s, q.personId, 'Пациент не найден.');
    const { rule, service } = await this.offer(s, q.offerId);
    const [days, doctors] = await Promise.all([this.schedule.free(s, { ...period, durationMin: service.minutes }), this.staff.doctors(s)]);
    const suits = new Set(doctors.filter((d) => rule.specialties.includes(d.specialty)).map((d) => d.id));
    return offered(days.map((d) => ({ ...d, slots: d.slots.filter((x) => suits.has(x.doctorId)) })), now);
  }

  /** Время, которого сервер не предлагал, не принимается. */
  private pick(days: { slots: FreeSlotDto[] }[], want: CabinetSlotDto): FreeSlotDto {
    const at = Date.parse(want.start);
    const slot = days.flatMap((d) => d.slots).find((x) => Date.parse(x.start) === at && x.doctorId === want.doctorId);
    if (!slot) throw taken();
    return slot;
  }

  private async asPatient<T>(work: Promise<T>): Promise<T> {
    try {
      return await work;
    } catch (e) {
      throw e instanceof ApiException && SLOT_GONE.has(e.code) ? taken() : e;
    }
  }

  private async people(s: PatientSession, ids: string[]): Promise<CabinetPersonDto[]> {
    if (ids.length === 0) return [];
    const border = adultBorn(await clinicToday(this.db as Trx, s.clinicId));
    const rows = await Promise.all(ids.map((id) => this.patients.row(this.db, s, id)));
    return rows.map((p) => ({ id: p.id, name: `${p.first_name} ${p.last_name[0]}.`, child: String(p.birth_date) > border }));
  }

  private async lockPhone(trx: Trx, s: PatientSession): Promise<void> {
    await sql`SELECT pg_advisory_xact_lock(hashtext('cabinet-phone'), hashtext(${s.phone}))`.execute(trx);
  }

  private async attach(trx: Trx, s: PatientSession, patientId: string, isNew: boolean): Promise<void> {
    await trx.insertInto('cabinet_session_person').values({ session_id: s.sessionId, patient_id: patientId, is_new: isNew }).onConflict((c) => c.doNothing()).execute();
  }
}

/** Родившиеся позже этой даты — младше 18 лет. */
const adultBorn = (today: string) => `${Number(today.slice(0, 4)) - 18}${today.slice(4)}`;
const offered = <T extends { date: string; slots: FreeSlotDto[] }>(days: T[], now: number) => days.map((d) => ({ date: d.date, slots: offeredSlots(d, now) })).filter((d) => d.slots.length > 0);

function viewOf(a: PatientVisit | Visit) {
  const now = Date.now();
  const v = visitView({ title: '', ...a }, now);
  return { ...v, open: ['booked', 'confirmed'].includes(a.status) && a.start.getTime() > now };
}
