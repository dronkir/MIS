import { MOVABLE_STATUSES } from '../../domain/appointment';
import { contractErrors, type ContractField, contractForm, isMinor, needsArrivalForm, needsDesk } from '../../domain/arrival';
import { adminDocsReady, isSigned } from '../../domain/consents';
import { healthFormStatus, questionsFor, syncHealthForm, validateAnswers } from '../../domain/healthForm';
import { type KioskApi, LOCK_MIN, MAX_ATTEMPTS } from '../../domain/kiosk';
import { phoneDigits } from '../../domain/masks';
import { clinicParts } from '../../domain/time';
import type { Appointment, Patient, PatientSubmission } from '../../domain/types';
import { ApiError } from '../contract';
import * as fx from './fixtures';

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
  const minorOf = (p: Patient) => isMinor(p.birthDate, fx.DEMO_TODAY);
  const sexOf = (p: Patient) => db.submissions[p.id]?.data.sex || p.sex;
  const missing = (a: Appointment, p: Patient): ContractField[] =>
    needsArrivalForm({ firstVisit: a.firstVisit, adminDocsReady: adminDocsReady(p) })
      ? (Object.keys(contractErrors(contractForm(p, db.submissions[p.id]?.data), minorOf(p))) as ContractField[])
      : [];
  const needConsent = (p: Patient, given: boolean) => {
    if (isSigned(p, 'pd_consent')) return;
    if (!given) fail('CONSENT_REQUIRED', 'Без согласия на обработку данных оформить документы может только администратор.');
    audit('kiosk.consent', `пациент ${p.id}: согласие на обработку введённых данных`);
  };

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
        data: missing(a, p),
        minor: minorOf(p),
        sex: sexOf(p),
        consent: !isSigned(p, 'pd_consent'),
        health: ['missing', 'expired'].includes(healthFormStatus(p.healthForm, fx.DEMO_TODAY)),
      });
    },

    async submitData(data, consent) {
      const { a, p } = here();
      needConsent(p, consent);
      const asked = missing(a, p);
      const was = db.submissions[p.id]?.data;
      // Пациент дополняет, а не правит: поля, которые в карточке уже есть, с общего экрана не меняются.
      const allowed = (k: ContractField) => asked.includes(k) || ((k === 'email' || k === 'inn') && !contractForm(p, was)[k]);
      const given = Object.fromEntries(Object.entries(data).filter(([k, v]) => v?.trim() && allowed(k as ContractField)));
      const form = { ...contractForm(p, was), ...given };
      // Чего в старой карточке не хватает, но на этом приходе не спрашивали, пациента не задерживает.
      const errors = Object.fromEntries(Object.entries(contractErrors(form, minorOf(p))).filter(([k]) => k in given || asked.includes(k as ContractField)));
      if (Object.keys(errors).length > 0) throw new ApiError('VALIDATION', 'Проверьте поля.', errors);
      const { repName, repDoc, ...fields } = given;
      if (Object.keys(given).length > 0) {
        db.submissions[p.id] = {
          id: nextId('sub'),
          channel: 'kiosk',
          createdAt: fx.DEMO_NOW,
          data: { ...was, ...fields, ...((repName || repDoc) && { representative: { fullName: form.repName, document: form.repDoc } }) },
        };
        audit('submission.created', `пациент ${p.id}: полей ${Object.keys(given).length}`);
      }
      return delay(undefined);
    },

    async submitHealth(answers, consent) {
      const { p } = here();
      needConsent(p, consent);
      const sex = sexOf(p);
      const errors = validateAnswers(answers, sex);
      if (Object.keys(errors).length > 0) throw new ApiError('VALIDATION', 'Ответьте на все вопросы.', errors);
      const allowed = new Set<string>(questionsFor(sex).map((q) => q.id));
      p.healthForm = {
        version: (p.healthForm?.version ?? 0) + 1,
        answers: structuredClone(Object.fromEntries(Object.entries(answers).filter(([k]) => allowed.has(k)))),
        filledAt: fx.DEMO_NOW,
        source: 'patient_online',
        filledBy: 'пациент',
      };
      syncHealthForm(p);
      audit('health_form.save', `пациент ${p.id}`);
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
