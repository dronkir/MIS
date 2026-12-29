import type { AppApi } from '../../domain/app';
import { isUpcoming } from '../../domain/cabinet';
import { adminDocsReady } from '../../domain/consents';
import type { Appointment, Patient, PatientSubmission } from '../../domain/types';
import { ApiError } from '../contract';
import { type CabinetDeps, createCabinetMock } from './cabinetMock';
import * as fx from './fixtures';
import { createIntake } from './intake';

type Deps = CabinetDeps & { db: CabinetDeps['db'] & { submissions: Record<string, PatientSubmission> } };

/** Фасад приложения в памяти браузера: кабинет плюс подготовка к визиту. */
export function createAppMock(deps: Deps): AppApi {
  const { db, delay, audit, via } = deps;
  const cabinet = createCabinetMock(deps);
  const intake = createIntake({ db, nextId: deps.nextId, audit });

  /** Кабинет сам отвечает, свой ли это пациент: чужой неотличим от несуществующего. */
  const own = async (id: string): Promise<{ p: Patient; next?: Appointment }> => {
    await cabinet.visits(id);
    const next = db.appointments.filter((a) => a.patientId === id && isUpcoming(a, fx.DEMO_NOW)).sort((a, b) => a.start.localeCompare(b.start))[0];
    return { p: db.patients.find((p) => p.id === id)!, next };
  };
  const ownVisit = async (id: string) => {
    const { p, next } = await own(id);
    if (!next) throw new ApiError('INVALID_STATUS', 'Предстоящих визитов нет, данные пока не нужны.');
    return { p, next };
  };

  return {
    ...cabinet,

    async prep(personId) {
      const { p, next } = await own(personId);
      if (!next) return null;
      return { visitId: next.id, start: next.start, sent: Boolean(db.submissions[p.id]), signed: adminDocsReady(p), ...intake.needs(next, p) };
    },

    async submitData(personId, data, consent) {
      const { p, next } = await ownVisit(personId);
      intake.submitData(next, p, data, consent, 'app');
    },

    async profile(personId) {
      return intake.profile((await own(personId)).p);
    },

    async changeData(personId, data, consent) {
      intake.changeData((await own(personId)).p, data, consent);
    },

    async submitHealth(personId, answers, consent) {
      const { p } = await ownVisit(personId);
      intake.submitHealth(p, answers, consent, 'app');
    },

    async reminders(personId) {
      return Boolean((await own(personId)).p.reminderChannel);
    },

    async setReminders(personId, on) {
      const { p } = await own(personId);
      p.documents = p.documents.filter((d) => d.kind !== 'reminders_consent' || (on && d.signedAt));
      if (on && !p.documents.some((d) => d.kind === 'reminders_consent')) {
        p.documents.push({ kind: 'reminders_consent', signedAt: fx.DEMO_NOW, signedBy: via.actor, scanAttached: false });
      }
      p.reminderChannel = on ? (p.reminderChannel ?? 'sms') : null;
      audit(on ? 'reminders.consent' : 'reminders.withdrawn', `пациент ${p.id} (${via.actor})`);
      return delay(undefined);
    },

    async deleteAccess() {
      if ((await cabinet.session()).stage !== 'ready') throw new ApiError('SIGN_IN', 'Войдите ещё раз: подтвердите номер телефона.');
      audit('app.access_deleted', `доступ удалён (${via.actor})`);
      await cabinet.signOut();
    },
  };
}
