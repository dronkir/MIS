import { MOVABLE_STATUSES } from '../../domain/appointment';
import { needsDesk } from '../../domain/arrival';
import { type KioskApi, LOCK_MIN, MAX_ATTEMPTS } from '../../domain/kiosk';
import { phoneDigits } from '../../domain/masks';
import { clinicParts } from '../../domain/time';
import type { Appointment, Patient, PatientSubmission } from '../../domain/types';
import { ApiError } from '../contract';
import * as fx from './fixtures';
import { createIntake } from './intake';

interface Deps {
  db: { patients: Patient[]; appointments: Appointment[]; submissions: Record<string, PatientSubmission> };
  markArrived: (a: Appointment) => void;
  nextId: (prefix: string) => string;
  delay: <T>(value: T) => Promise<T>;
  audit: (action: string, details: string) => void;
}

/** Фасад киоска в памяти браузера: те же визиты и карточки, что видит администратор. */
export function createKioskMock({ db, markArrived, nextId, delay, audit }: Deps): KioskApi {
  let offered: string[] = [];
  let current: Appointment | null = null;
  let failures = 0;
  let lockedUntil = 0;

  const fail = (code: string, message: string): never => {
    throw new ApiError(code, message);
  };
  const patient = (a: Appointment) => db.patients.find((p) => p.id === a.patientId)!;
  const here = () => {
    const a = current ?? fail('SESSION', 'Время вышло. Начните сначала.');
    return { a, p: patient(a) };
  };
  const intake = createIntake({ db, nextId, audit });

  return {
    async identify(phone, birthDate) {
      if (Date.now() < lockedUntil) fail('TOO_MANY', 'Слишком много попыток. Подойдите к администратору, он отметит вас.');
      const digits = phoneDigits(phone);
      const who = new Set(db.patients.filter((p) => phoneDigits(p.phone) === digits && p.birthDate === birthDate).map((p) => p.id));
      const visits = db.appointments
        .filter((a) => who.has(a.patientId) && clinicParts(a.start).date === fx.DEMO_TODAY && [...MOVABLE_STATUSES, 'arrived'].includes(a.status))
        .sort((a, b) => a.start.localeCompare(b.start));
      current = null;
      offered = visits.map((a) => a.id);
      if (visits.length > 0) failures = 0;
      else if (++failures >= MAX_ATTEMPTS) {
        failures = 0;
        lockedUntil = Date.now() + LOCK_MIN * 60_000;
        audit('kiosk.locked', `${MAX_ATTEMPTS} неудачных попыток подряд`);
      }
      return delay(visits.map(({ id, start }) => ({ id, start })));
    },

    async checkIn(visitId) {
      const a = (offered.includes(visitId) && db.appointments.find((x) => x.id === visitId)) || fail('NOT_FOUND', 'Запись не найдена. Начните сначала.');
      const already = a.status === 'arrived';
      if (!already) {
        if (!MOVABLE_STATUSES.includes(a.status)) fail('INVALID_STATUS', 'Запись только что изменили. Подойдите к администратору.');
        // Сразу, а не после анкет: если пациент бросит заполнять, врач и администратор всё равно знают, что он в клинике.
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
      return delay({ start: a.start, desk: needsDesk(p, db.submissions[p.id]) });
    },

    async finish() {
      current = null;
      offered = [];
      return delay(undefined);
    },
  };
}
