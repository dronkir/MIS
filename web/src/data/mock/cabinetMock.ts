import { canChangeConfirmation, holdsSlot, MOVABLE_STATUSES } from '../../domain/appointment';
import {
  type CabinetApi,
  type CabinetOffer,
  type CabinetPerson,
  COMPLAINT_MAX,
  HORIZON_DAYS,
  isUpcoming,
  MAX_UPCOMING,
  MOVE_LEAD_MIN,
  offeredSlots,
  soon,
  toCabinetVisit,
} from '../../domain/cabinet';
import { isCompletePhone, phoneDigits } from '../../domain/masks';
import { checkSlot, freeDay } from '../../domain/schedule';
import { specialtyFor } from '../../domain/services';
import { addDays, addMinutes, ageOn, clinicParts, durationMin, overlaps } from '../../domain/time';
import type { Appointment, Employee, Patient, RoomBlock, Shift } from '../../domain/types';
import { ApiError } from '../contract';
import * as fx from './fixtures';

const DEMO_CODE = '1234';
const RESEND_SEC = 60;
const MAX_ATTEMPTS = 5;
/** Кто записал и перенёс: сотрудник видит это в визите и истории пациента. */
export const VIA_SITE = { actor: 'пациент через сайт', source: 'Сайт' };
export const VIA_APP = { actor: 'пациент через приложение', source: 'Мобильное приложение' };
const MOVE_REASON = 'Просьба пациента';

/** Что можно записать с сайта самому. Лечение по плану назначает врач, его записывает администратор. */
const OFFERS: { id: string; serviceId: string; title: string; hint: string; urgent?: boolean; specialties?: string[] }[] = [
  { id: 'pain', serviceId: 'k-01', title: 'Болит зуб', hint: 'Осмотр врача в ближайшее свободное время', urgent: true, specialties: ['терапевт', 'хирург'] },
  { id: 'therapist', serviceId: 'k-01', title: 'Консультация терапевта', hint: 'Осмотр и план лечения. Если вы у нас впервые, начните с неё' },
  { id: 'hygiene', serviceId: 'k-07', title: 'Профессиональная чистка', hint: 'Снятие камня и налёта', specialties: ['терапевт'] },
  { id: 'surgeon', serviceId: 'k-02', title: 'Консультация хирурга', hint: 'Удаление зубов, имплантация' },
  { id: 'ortho', serviceId: 'k-03', title: 'Консультация ортопеда', hint: 'Коронки, протезы, виниры' },
];

export interface CabinetDeps {
  via: { actor: string; source: string };
  db: { patients: Patient[]; appointments: Appointment[] };
  shifts: Shift[];
  blocks: RoomBlock[];
  doctors: () => Employee[];
  nextId: (prefix: string) => string;
  delay: <T>(value: T) => Promise<T>;
  audit: (action: string, details: string) => void;
}

/** Публичный фасад в памяти браузера: те же визиты и пациенты, что видит персонал. */
export function createCabinetMock({ via, db, shifts, blocks, doctors, nextId, delay, audit }: CabinetDeps): CabinetApi {
  let sent: { phone: string; attempts: number } | null = null;
  let phone: string | null = null;
  let identifyAttempts = 0;
  let people: string[] = [];

  const log = (action: string, details: string) => audit(action, `${details} (${via.actor})`);
  const fail = (code: string, message: string): never => {
    throw new ApiError(code, message);
  };
  const needPhone = () => phone ?? fail('SIGN_IN', 'Войдите ещё раз: подтвердите номер телефона.');
  const adultOn = (p: Pick<Patient, 'birthDate'>) => ageOn(p.birthDate, fx.DEMO_TODAY) >= 18;
  const brief = (p: Patient): CabinetPerson => ({ id: p.id, name: `${p.firstName} ${p.lastName[0]}.`, child: !adultOn(p) });
  const person = (id: string): Patient => {
    needPhone();
    // Чужой пациент неотличим от несуществующего.
    return (people.includes(id) && db.patients.find((p) => p.id === id)) || fail('NOT_FOUND', 'Пациент не найден.');
  };
  const visit = (id: string, version?: number): Appointment => {
    needPhone();
    const a = db.appointments.find((x) => x.id === id && people.includes(x.patientId)) ?? fail('NOT_FOUND', 'Запись не найдена.');
    if (version !== undefined && a.version !== version) fail('VERSION_CONFLICT', 'Клиника только что изменила эту запись. Проверьте её и повторите.');
    return a;
  };
  const offer = (id: string) => {
    const o = OFFERS.find((x) => x.id === id) ?? fail('NOT_FOUND', 'На эту услугу запись онлайн закрыта.');
    const service = fx.services.find((x) => x.id === o.serviceId && !x.archived) ?? fail('NOT_FOUND', 'На эту услугу запись онлайн закрыта.');
    return { ...o, service, specialties: o.specialties ?? [specialtyFor(service)] };
  };
  const working = () => doctors().filter((d) => !d.dismissed);

  const free = (minutes: number, doctorIds: Set<string>, moving?: Appointment) => {
    const out = [];
    for (let i = 0; i <= HORIZON_DAYS; i++) {
      const date = addDays(fx.DEMO_TODAY, i);
      const onDay = (x: { start: string }) => x.start.startsWith(date);
      const day = freeDay(date, minutes, fx.DEMO_NOW, db.appointments.filter(onDay), shifts.filter((x) => onDay(x) && doctorIds.has(x.doctorId)), blocks.filter(onDay), moving);
      // Срок следующего этапа назначил врач: раньше него нельзя, ткани ещё не зажили или лаборатория не готова.
      if (moving?.planId && date < clinicParts(moving.start).date) continue;
      const offered = offeredSlots(day, fx.DEMO_NOW);
      if (offered.slots.length > 0) out.push(offered);
    }
    return out;
  };
  const place = (slot: { start: string; doctorId: string }, minutes: number, allowed: Set<string>, moving?: Appointment) => {
    const offered = free(minutes, allowed, moving).some((d) => d.slots.some((x) => x.start === slot.start && x.doctorId === slot.doctorId));
    const roomId = shifts.find((x) => x.doctorId === slot.doctorId && x.start <= slot.start && slot.start < x.end)?.roomId;
    const taken = !roomId || checkSlot({ roomId, start: slot.start, durationMin: minutes, ignoreAppointmentId: moving?.id }, db.appointments, shifts, blocks).problems.length > 0;
    if (!offered || taken) fail('APPOINTMENT_OVERLAP', 'Это время только что заняли. Выберите другое.');
    return roomId!;
  };
  const noSelfOverlap = (patientId: string, start: string, end: string, exceptId?: string) => {
    if (db.appointments.some((a) => a.patientId === patientId && a.id !== exceptId && holdsSlot(a) && overlaps(start, end, a.start, a.end))) {
      fail('SELF_OVERLAP', 'На это время вы уже записаны. Выберите другое.');
    }
  };

  const freshStatus = (start: string): Pick<Appointment, 'status' | 'confirmedAt'> =>
    soon(start, fx.DEMO_NOW) ? { status: 'confirmed', confirmedAt: fx.DEMO_NOW } : { status: 'booked', confirmedAt: undefined };

  return {
    async info() {
      return delay({
        now: fx.DEMO_NOW,
        clinicPhone: fx.clinicPhone,
        clinicAddress: fx.clinicAddress,
        // Уволенные остаются: их имена нужны в истории визитов.
        doctors: doctors().map(({ id, fullName, specialty, practiceSince, bio }) => ({ id, fullName, specialty, practiceSince, bio })),
        offers: OFFERS.filter((o) => fx.services.some((x) => x.id === o.serviceId && !x.archived)).map((o): CabinetOffer => {
          const { service } = offer(o.id);
          return { id: o.id, title: o.title, hint: o.hint, urgent: o.urgent, durationMin: service.durationMin, priceKop: service.priceKop };
        }),
      });
    },

    async session() {
      if (!phone) return delay({ stage: 'guest' as const });
      if (people.length === 0) return delay({ stage: 'phone' as const, phone });
      return delay({ stage: 'ready' as const, phone, people: people.map((id) => brief(person(id))) });
    },

    async sendCode(to, consent) {
      if (!consent) fail('CONSENT_REQUIRED', 'Без согласия на обработку персональных данных записать вас нельзя.');
      if (!isCompletePhone(to) || !phoneDigits(to).startsWith('9')) fail('VALIDATION', 'Укажите мобильный номер: на него придёт код.');
      sent = { phone: to, attempts: 0 };
      log('cabinet.consent', 'согласие на обработку ПДн получено, код отправлен');
      return delay({ resendInSec: RESEND_SEC, demoCode: DEMO_CODE });
    },

    async verifyCode(to, code) {
      if (!sent || phoneDigits(sent.phone) !== phoneDigits(to)) throw new ApiError('CODE_EXPIRED', 'Код устарел. Запросите новый.');
      if (sent.attempts >= MAX_ATTEMPTS) fail('CODE_EXPIRED', 'Слишком много попыток. Запросите новый код.');
      sent.attempts += 1;
      if (code !== DEMO_CODE) fail('WRONG_CODE', 'Код не подошёл. Проверьте SMS и введите ещё раз.');
      phone = sent.phone;
      sent = null;
      people = [];
      identifyAttempts = 0;
      return delay(undefined);
    },

    async identify(birthDate) {
      const digits = phoneDigits(needPhone());
      if (identifyAttempts >= MAX_ATTEMPTS) fail('TOO_MANY', 'Слишком много попыток. Позвоните в клинику, администратор вас запишет.');
      identifyAttempts += 1;
      const found = db.patients.filter((p) => phoneDigits(p.phone) === digits && p.birthDate === birthDate && !people.includes(p.id));
      // Близнецы с одним телефоном: по дате рождения их не различить.
      if (found.length === 1) {
        people.push(found[0].id);
        identifyAttempts = 0;
        log('cabinet.identified', `пациент ${found[0].id}`);
      }
      return delay({ found: found.length === 1 });
    },

    async addPerson(input) {
      const own = needPhone();
      const names = { lastName: input.lastName.trim(), firstName: input.firstName.trim(), middleName: input.middleName.trim() };
      if (!names.lastName || !names.firstName) fail('VALIDATION', 'Укажите фамилию и имя.');
      if (input.birthDate > fx.DEMO_TODAY) fail('VALIDATION', 'Проверьте дату рождения.');
      const child = !adultOn(input);
      if (child && !input.representative?.trim()) fail('VALIDATION', 'Укажите ФИО родителя или законного представителя.');
      const key = (p: Pick<Patient, 'lastName' | 'firstName' | 'birthDate'>) => `${p.lastName} ${p.firstName} ${p.birthDate}`.toLowerCase().replaceAll('ё', 'е');
      // Тот же телефон, те же имя и дата рождения: это он и есть, вторую карточку не заводим.
      const same = db.patients.find((p) => phoneDigits(p.phone) === phoneDigits(own) && key(p) === key({ ...names, birthDate: input.birthDate }));
      if (same) {
        if (!people.includes(same.id)) people.push(same.id);
        return delay(brief(same));
      }
      const id = nextId('p');
      const p: Patient = {
        id,
        ...names,
        birthDate: input.birthDate,
        phone: own,
        sex: '',
        cardNo: id.slice(1).padStart(6, '0'),
        source: via.source,
        createdAt: fx.DEMO_NOW,
        representative: child ? { fullName: input.representative!.trim(), document: '' } : undefined,
        medicalAlerts: [],
        doctorAlerts: [],
        markers: [],
        complaints: [],
        reminderChannel: input.reminders ? 'sms' : null,
        documents: input.reminders ? [{ kind: 'reminders_consent', signedAt: fx.DEMO_NOW, signedBy: via.actor, scanAttached: false }] : [],
        advanceKop: 0,
      };
      db.patients.push(p);
      people.push(id);
      log('patient.created', `пациент ${id}`);
      return delay(brief(p));
    },

    async signOut() {
      phone = null;
      sent = null;
      people = [];
      return delay(undefined);
    },

    async visits(personId) {
      const p = person(personId);
      return delay(
        db.appointments
          .filter((a) => a.patientId === p.id)
          .sort((a, b) => a.start.localeCompare(b.start))
          .map((a) => toCabinetVisit(a, fx.DEMO_NOW)),
      );
    },

    async slots(q) {
      if ('visitId' in q) {
        const a = visit(q.visitId);
        // Лечение продолжает тот же врач, поэтому при переносе врач не меняется.
        return delay(free(durationMin(a.start, a.end), new Set([a.doctorId]), a));
      }
      person(q.personId);
      const o = offer(q.offerId);
      return delay(free(o.service.durationMin, new Set(working().filter((d) => o.specialties.includes(d.specialty)).map((d) => d.id))));
    },

    async book({ personId, offerId, slot, complaint }) {
      const p = person(personId);
      const o = offer(offerId);
      const text = complaint?.trim() ?? '';
      if (o.urgent && !text) fail('VALIDATION', 'Опишите, что беспокоит: врач подготовится к приёму.');
      if (text.length > COMPLAINT_MAX) fail('VALIDATION', `Опишите короче: до ${COMPLAINT_MAX} знаков.`);
      if (db.appointments.filter((a) => a.patientId === p.id && isUpcoming(a, fx.DEMO_NOW)).length >= MAX_UPCOMING) {
        fail('TOO_MANY_VISITS', `Онлайн можно держать не больше ${MAX_UPCOMING} записей. Перенесите имеющуюся или позвоните в клинику.`);
      }
      const minutes = o.service.durationMin;
      const end = addMinutes(slot.start, minutes);
      noSelfOverlap(p.id, slot.start, end);
      const roomId = place(slot, minutes, new Set(working().filter((d) => o.specialties.includes(d.specialty)).map((d) => d.id)));
      const a: Appointment = {
        id: nextId('a'),
        patientId: p.id,
        doctorId: slot.doctorId,
        roomId,
        start: slot.start,
        end,
        ...freshStatus(slot.start),
        title: o.urgent ? 'Острая боль, осмотр' : o.service.name,
        serviceIds: [o.service.id],
        source: via.source,
        firstVisit: !db.appointments.some((x) => x.patientId === p.id && x.status === 'completed'),
        createdBy: via.actor,
        version: 1,
      };
      db.appointments.push(a);
      if (text) p.complaints.push({ id: nextId('c'), text, status: 'active', createdAt: fx.DEMO_NOW, createdBy: via.actor, appointmentId: a.id });
      else {
        const open = p.complaints.find((c) => c.status === 'active' && !c.appointmentId);
        if (open) open.appointmentId = a.id;
      }
      log('appointment.created', `визит ${a.id}, пациент ${p.id}`);
      return delay(toCabinetVisit(a, fx.DEMO_NOW));
    },

    async move(visitId, slot, version) {
      const a = visit(visitId, version);
      if (!toCabinetVisit(a, fx.DEMO_NOW).canMove) {
        fail('TOO_LATE', MOVABLE_STATUSES.includes(a.status) ? `До визита меньше ${MOVE_LEAD_MIN / 60} часов. Чтобы перенести его, позвоните в клинику.` : 'Эту запись уже нельзя перенести.');
      }
      const minutes = durationMin(a.start, a.end);
      const end = addMinutes(slot.start, minutes);
      noSelfOverlap(a.patientId, slot.start, end, a.id);
      const roomId = place(slot, minutes, new Set([a.doctorId]), a);
      a.reschedules = [...(a.reschedules ?? []), { at: fx.DEMO_NOW, fromStart: a.start, toStart: slot.start, reason: MOVE_REASON, who: via.actor }];
      Object.assign(a, { start: slot.start, end, roomId, ...freshStatus(slot.start), confirmedBy: undefined, cancelRequestedAt: undefined, version: a.version + 1 });
      log('appointment.rescheduled', `визит ${a.id} → ${slot.start}`);
      return delay(undefined);
    },

    async confirm(visitId, version) {
      const a = visit(visitId, version);
      if (!canChangeConfirmation(a, fx.DEMO_NOW, () => true)) fail('INVALID_STATUS', 'Время визита уже наступило.');
      // confirmedBy пусто: ответил сам пациент, как и на напоминание.
      Object.assign(a, { status: 'confirmed', confirmedAt: fx.DEMO_NOW, confirmedBy: undefined, cancelRequestedAt: undefined, version: a.version + 1 });
      log('appointment.confirmed', `визит ${a.id}`);
      return delay(undefined);
    },

    async requestCancel(visitId, version) {
      const a = visit(visitId, version);
      if (!toCabinetVisit(a, fx.DEMO_NOW).canCancel) fail('INVALID_STATUS', 'Эту запись уже нельзя отменить.');
      a.cancelRequestedAt = fx.DEMO_NOW;
      a.version += 1;
      log('appointment.cancel_requested', `визит ${a.id}`);
      return delay(undefined);
    },
  };
}
