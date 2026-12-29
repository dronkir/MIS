import { canChangeConfirmation, MOVABLE_STATUSES } from '../../domain/appointment';
import { type CabinetApi, type CabinetPerson, MOVE_LEAD_MIN, toCabinetVisit } from '../../domain/cabinet';
import { isCompletePhone, phoneDigits } from '../../domain/masks';
import { addMinutes, ageOn, durationMin } from '../../domain/time';
import type { Appointment, Patient } from '../../domain/types';
import { ApiError } from '../contract';
import * as fx from './fixtures';
import { createSelfBooking, type SelfBookingDeps } from './selfBooking';

const DEMO_CODE = '1234';
const RESEND_SEC = 60;
const MAX_ATTEMPTS = 5;
/** Кто записал и перенёс: сотрудник видит это в визите и истории пациента. */
export const VIA_SITE = { actor: 'пациент через сайт', source: 'Сайт' };
export const VIA_APP = { actor: 'пациент через приложение', source: 'Мобильное приложение' };
const MOVE_REASON = 'Просьба пациента';

export type CabinetDeps = SelfBookingDeps & { delay: <T>(value: T) => Promise<T> };

/** Публичный фасад в памяти браузера: те же визиты и пациенты, что видит персонал. */
export function createCabinetMock({ via, db, shifts, blocks, doctors, nextId, delay, audit }: CabinetDeps): CabinetApi {
  const booking = createSelfBooking({ via, db, shifts, blocks, doctors, nextId, audit });
  const { free, place, noSelfOverlap, freshStatus } = booking;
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

  return {
    async info() {
      return delay(booking.info());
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
      const p = booking.addPatient(needPhone(), input);
      if (!people.includes(p.id)) people.push(p.id);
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
      return delay(booking.slots(q.offerId));
    },

    async book({ personId, ...input }) {
      return delay(toCabinetVisit(booking.book(person(personId), input), fx.DEMO_NOW));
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
