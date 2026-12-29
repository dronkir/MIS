import type { AppApi } from '../../domain/app';
import { addMinutes } from '../../domain/time';
import { byId, httpCabinetApi, patientHttp, type TokenStore } from './cabinetApi';
import { ApiError } from '../contract';
import { call } from './client';

const notYet = async (): Promise<never> => {
  throw new ApiError('NOT_AVAILABLE', 'Этот раздел скоро появится. Изменить данные можно в клинике или по телефону.');
};

/** Приложение пациента на настоящем сервере: кабинет плюс подготовка к визиту. */
export function httpAppApi(baseUrl: string, onSignedOut: () => void, store: TokenStore): AppApi {
  const client = { client: 'mobile', store } as const;
  const http = patientHttp(baseUrl, onSignedOut, store);
  return {
    ...httpCabinetApi(baseUrl, onSignedOut, client),
    async prep(id) {
      const { visit } = await call(http.GET('/api/public/v1/me/people/{id}/prep', byId(id)));
      return visit ? { ...visit, start: addMinutes(visit.start, 0) } : null;
    },
    submitData: (id, { sex, ...data }, consent) =>
      call(http.POST('/api/public/v1/me/people/{id}/submissions', { ...byId(id), body: { consent, data: { ...data, ...(sex && { sex: sex as 'М' | 'Ж' }) } } })),
    // Серверной части «Моих данных» ещё нет.
    profile: notYet,
    changeData: notYet,
    submitHealth: (id, answers, consent) => call(http.POST('/api/public/v1/me/people/{id}/health-form', { ...byId(id), body: { answers, consent } })),
    reminders: async (id) => (await call(http.GET('/api/public/v1/me/people/{id}/reminders', byId(id)))).on,
    setReminders: (id, on) => call(http.PUT('/api/public/v1/me/people/{id}/reminders', { ...byId(id), body: { on } })),
    async deleteAccess() {
      await call(http.DELETE('/api/public/v1/me'));
      store.set(null);
    },
  };
}
