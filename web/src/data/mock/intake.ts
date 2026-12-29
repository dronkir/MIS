import { contractErrors, type ContractField, contractForm, type ContractForm, isMinor, needsArrivalForm } from '../../domain/arrival';
import { changeErrors, hideNumber, type PersonProfile, SECRET_FIELDS } from '../../domain/app';
import { adminDocsReady, isSigned } from '../../domain/consents';
import { type HealthAnswers, healthFormStatus, questionsFor, syncHealthForm, validateAnswers } from '../../domain/healthForm';
import type { Appointment, Patient, PatientSubmission, SubmissionData } from '../../domain/types';
import { ApiError } from '../contract';
import * as fx from './fixtures';

interface Deps {
  db: { submissions: Record<string, PatientSubmission> };
  nextId: (prefix: string) => string;
  audit: (action: string, details: string) => void;
}
type Channel = 'kiosk' | 'app';

/** Что пациент вводит сам, в киоске или в приложении. Правила одни: спрашиваем только недостающее, в карточку попадает после сверки. */
export function createIntake({ db, nextId, audit }: Deps) {
  const minorOf = (p: Patient) => isMinor(p.birthDate, fx.DEMO_TODAY);
  const sexOf = (p: Patient) => db.submissions[p.id]?.data.sex || p.sex;
  const missing = (a: Appointment, p: Patient): ContractField[] =>
    needsArrivalForm({ firstVisit: a.firstVisit, adminDocsReady: adminDocsReady(p) })
      ? (Object.keys(contractErrors(contractForm(p, db.submissions[p.id]?.data), minorOf(p))) as ContractField[])
      : [];
  const needConsent = (p: Patient, given: boolean, channel: Channel) => {
    if (isSigned(p, 'pd_consent')) return;
    if (!given) throw new ApiError('CONSENT_REQUIRED', 'Без согласия на обработку данных оформить документы может только администратор.');
    audit(`${channel}.consent`, `пациент ${p.id}: согласие на обработку введённых данных`);
  };

  const store = (p: Patient, given: Partial<ContractForm>, form: ContractForm, channel: Channel) => {
    const { repName, repDoc, ...fields } = given;
    db.submissions[p.id] = {
      id: nextId('sub'),
      channel,
      createdAt: fx.DEMO_NOW,
      data: { ...db.submissions[p.id]?.data, ...(fields as SubmissionData), ...((repName || repDoc) && { representative: { fullName: form.repName, document: form.repDoc } }) },
    };
    audit('submission.created', `пациент ${p.id}: полей ${Object.keys(given).length}`);
  };

  return {
    profile(p: Patient): PersonProfile {
      const now = contractForm(p);
      const fields = contractForm(p, db.submissions[p.id]?.data);
      const pending = (Object.keys(fields) as ContractField[]).filter((k) => fields[k] !== now[k]);
      for (const k of SECRET_FIELDS) fields[k] = hideNumber(fields[k]);
      const status = healthFormStatus(p.healthForm, fx.DEMO_TODAY);
      return {
        fullName: [p.lastName, p.firstName, p.middleName].filter(Boolean).join(' '),
        birthDate: p.birthDate,
        phone: p.phone,
        minor: minorOf(p),
        fields,
        pending,
        consent: !isSigned(p, 'pd_consent'),
        health: { status: status === 'unconfirmed' ? 'ok' : status, filledAt: p.healthForm?.filledAt },
      };
    },

    /** Правка из «Моих данных»: можно менять и заполненное, но в карточку оно попадёт только после сверки. */
    changeData(p: Patient, data: Partial<ContractForm>, consent: boolean) {
      needConsent(p, consent, 'app');
      const was = contractForm(p, db.submissions[p.id]?.data);
      const given = Object.fromEntries(Object.entries(data).filter(([k, v]) => v?.trim() && v !== was[k as ContractField] && !(k === 'sex' && was.sex))) as Partial<ContractForm>;
      const form = { ...was, ...given };
      const minor = minorOf(p);
      const errors = { ...Object.fromEntries(Object.entries(contractErrors(form, minor)).filter(([k]) => k in given || (k === 'repDoc' && given.repName) || (k === 'repName' && given.repDoc))), ...changeErrors(data) };
      if (Object.keys(errors).length > 0) throw new ApiError('VALIDATION', 'Проверьте поля.', errors);
      if (Object.keys(given).length > 0) store(p, given, form, 'app');
    },

    needs: (a: Appointment, p: Patient) => ({
      data: missing(a, p),
      minor: minorOf(p),
      sex: sexOf(p),
      consent: !isSigned(p, 'pd_consent'),
      health: ['missing', 'expired'].includes(healthFormStatus(p.healthForm, fx.DEMO_TODAY)),
    }),

    submitData(a: Appointment, p: Patient, data: Partial<ContractForm>, consent: boolean, channel: Channel) {
      needConsent(p, consent, channel);
      const asked = missing(a, p);
      const was = db.submissions[p.id]?.data;
      // Пациент дополняет, а не правит: поля, которые в карточке уже есть, сам он не меняет.
      const allowed = (k: ContractField) => asked.includes(k) || ((k === 'email' || k === 'inn') && !contractForm(p, was)[k]);
      const given = Object.fromEntries(Object.entries(data).filter(([k, v]) => v?.trim() && allowed(k as ContractField)));
      const form = { ...contractForm(p, was), ...given };
      // Чего в старой карточке не хватает, но на этом приходе не спрашивали, пациента не задерживает.
      const errors = Object.fromEntries(Object.entries(contractErrors(form, minorOf(p))).filter(([k]) => k in given || asked.includes(k as ContractField)));
      if (Object.keys(errors).length > 0) throw new ApiError('VALIDATION', 'Проверьте поля.', errors);
      if (Object.keys(given).length === 0) return;
      store(p, given, form, channel);
    },

    submitHealth(p: Patient, answers: HealthAnswers, consent: boolean, channel: Channel) {
      needConsent(p, consent, channel);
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
    },
  };
}
