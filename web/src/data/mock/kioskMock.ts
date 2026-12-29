import { MOVABLE_STATUSES } from '../../domain/appointment';
import { isMinor, needsPapers } from '../../domain/arrival';
import { isSigned } from '../../domain/consents';
import { KIOSK_LEAD_MIN, type KioskApi, LOCK_MIN, MAX_ATTEMPTS } from '../../domain/kiosk';
import { phoneDigits } from '../../domain/masks';
import { clinicParts } from '../../domain/time';
import type { Appointment, Patient, PatientSubmission } from '../../domain/types';
import { ApiError } from '../contract';
import * as fx from './fixtures';
import type { createKioskPay } from './kioskPay';
import { createIntake } from './intake';
import { createSelfBooking, type SelfBookingDeps } from './selfBooking';

const VIA_KIOSK = { actor: 'пациент в киоске', source: 'Киоск' };

interface Deps extends Omit<SelfBookingDeps, 'via'> {
  db: SelfBookingDeps['db'] & { submissions: Record<string, PatientSubmission> };
  markArrived: (a: Appointment) => void;
  pay: Pick<ReturnType<typeof createKioskPay>, 'billOf' | 'checking' | 'pay' | 'cancel' | 'wantCash'>;
  delay: <T>(value: T) => Promise<T>;
}

/** Фасад киоска в памяти браузера: те же визиты и карточки, что видит персонал. */
export function createKioskMock({ db, shifts, blocks, doctors, markArrived, pay, nextId, delay, audit }: Deps): KioskApi {
  let offered: string[] = [];
  let current: Appointment | null = null;
  let booker: { phone: string; birthDate: string; patient?: Patient } | null = null;
  let payer: string | null = null;
  let failures = 0;
  let lastMiss = '';
  let lockedUntil = 0;

  const fail = (code: string, message: string): never => {
    throw new ApiError(code, message);
  };
  const patient = (a: Appointment) => db.patients.find((p) => p.id === a.patientId)!;
  const here = () => {
    const a = current ?? fail('SESSION', 'Время вышло. Начните сначала.');
    return { a, p: patient(a) };
  };
  const checkLock = () => {
    if (Date.now() < lockedUntil) fail('TOO_MANY', `Слишком много попыток. Повторите через ${LOCK_MIN} минут.`);
  };
  const missed = (phone: string, birthDate: string) => {
    // Не нашли визит, и пациент тут же записывается с теми же данными: это одна попытка, а не две.
    const key = `${phoneDigits(phone)} ${birthDate}`;
    if (key === lastMiss) return;
    lastMiss = key;
    if (++failures < MAX_ATTEMPTS) return;
    failures = 0;
    lockedUntil = Date.now() + LOCK_MIN * 60_000;
    audit('kiosk.locked', `${MAX_ATTEMPTS} неудачных попыток подряд`);
  };
  const succeeded = () => {
    failures = 0;
    lastMiss = '';
  };
  const byPhone = (phone: string, birthDate: string) => db.patients.filter((p) => phoneDigits(p.phone) === phoneDigits(phone) && p.birthDate === birthDate);
  const booking = createSelfBooking({ via: VIA_KIOSK, leadMin: KIOSK_LEAD_MIN, kiosk: true, db, shifts, blocks, doctors, nextId, audit });
  const bookingFor = () => booker ?? fail('SESSION', 'Время вышло. Начните сначала.');
  const needConsent = (p: Patient | undefined, given: boolean) => {
    if (p && isSigned(p, 'pd_consent')) return;
    if (!given) fail('CONSENT_REQUIRED', 'Без согласия на обработку данных записать вас нельзя.');
  };
  const payerId = () => payer ?? fail('SESSION', 'Время вышло. Начните сначала.');
  const intake = createIntake({ db, nextId, audit });

  return {
    async identify(phone, birthDate) {
      checkLock();
      const who = new Set(byPhone(phone, birthDate).map((p) => p.id));
      const visits = db.appointments
        .filter((a) => who.has(a.patientId) && clinicParts(a.start).date === fx.DEMO_TODAY && [...MOVABLE_STATUSES, 'arrived'].includes(a.status))
        .sort((a, b) => a.start.localeCompare(b.start));
      current = null;
      offered = visits.map((a) => a.id);
      if (visits.length > 0) succeeded();
      else missed(phone, birthDate);
      return delay(visits.map(({ id, start }) => ({ id, start })));
    },

    async checkIn(visitId) {
      const a = (offered.includes(visitId) && db.appointments.find((x) => x.id === visitId)) || fail('NOT_FOUND', 'Запись не найдена. Начните сначала.');
      const already = a.status === 'arrived';
      if (!already) {
        if (!MOVABLE_STATUSES.includes(a.status)) fail('INVALID_STATUS', 'Запись только что изменили. Начните сначала.');
        // Сразу, а не после анкет: если пациент бросит заполнять, врач всё равно знает, что он в клинике.
        markArrived(a);
        a.arrivedVia = 'kiosk';
        audit('appointment.arrived', `визит ${a.id}`);
      }
      current = a;
      offered = [];
      const p = patient(a);
      return delay({
        start: a.start,
        already,
        ...intake.needs(a, p),
      });
    },

    async submitData(data, consent) {
      const { a, p } = here();
      intake.submitData(a, p, data, consent, 'kiosk');
      return delay(undefined);
    },

    async submitHealth(answers, consent) {
      intake.submitHealth(here().p, answers, consent, 'kiosk');
      return delay(undefined);
    },

    async result() {
      const { a, p } = here();
      return delay({ start: a.start, papers: needsPapers(p, db.submissions[p.id]) });
    },

    async bookIdentify(phone, birthDate) {
      checkLock();
      const found = byPhone(phone, birthDate);
      // Близнецов с одним телефоном по дате рождения не различить: спросим имя, и карточка найдётся по нему.
      const p = found.length === 1 ? found[0] : undefined;
      booker = { phone, birthDate, patient: p };
      if (p) {
        succeeded();
        // Сразу, а не после выбора времени: иначе пациент заполнит всё зря.
        booking.checkLimit(p);
      } else missed(phone, birthDate);
      return delay({ known: Boolean(p), minor: isMinor(birthDate, fx.DEMO_TODAY), consent: !p || !isSigned(p, 'pd_consent') });
    },

    async bookPerson(input, consent) {
      const b = bookingFor();
      needConsent(undefined, consent);
      const p = booking.addPatient(b.phone, { ...input, birthDate: b.birthDate });
      booking.checkLimit(p);
      b.patient = p;
      audit('kiosk.consent', `пациент ${p.id}: согласие на обработку введённых данных`);
      return delay(undefined);
    },

    async bookInfo() {
      bookingFor();
      const { offers, doctors: all } = booking.info();
      return delay({ offers, doctors: all });
    },

    async bookSlots(offerId) {
      bookingFor();
      return delay(booking.slots(offerId));
    },

    async book(input, consent) {
      const { patient: p = fail('SESSION', 'Время вышло. Начните сначала.') } = bookingFor();
      needConsent(p, consent);
      const a = booking.book(p, input);
      succeeded();
      booker = null;
      return delay({ start: a.start });
    },

    async payIdentify(phone, birthDate) {
      checkLock();
      const found = byPhone(phone, birthDate);
      if (found.length > 0) succeeded();
      else missed(phone, birthDate);
      // У близнецов с одним телефоном счета разные: берём того, кому есть что платить.
      const p = found.find((x) => pay.checking(x.id)) ?? found.find((x) => pay.billOf(x.id));
      payer = p?.id ?? null;
      if (!p) return delay({ state: 'none' });
      if (pay.checking(p.id)) return delay({ state: 'checking' });
      return delay({ state: 'bill', bill: pay.billOf(p.id)! });
    },
    async pay(input) {
      return pay.pay(payerId(), input);
    },
    async payCancel() {
      pay.cancel();
    },
    async payCash() {
      pay.wantCash(payerId());
      return delay(undefined);
    },

    async finish() {
      payer = null;
      current = null;
      booker = null;
      offered = [];
      return delay(undefined);
    },
  };
}
