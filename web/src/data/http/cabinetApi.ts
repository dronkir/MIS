import { createApiClient } from '@minimis/api-client';
import type { CabinetApi } from '../../domain/cabinet';
import { maskPhone } from '../../domain/masks';
import { addMinutes } from '../../domain/time';
import { call } from './client';

const TOKEN = 'minimis-cabinet';
/** Где лежит токен сеанса. У приложения это защищённое хранилище телефона (mobile/src/vault.ts). */
export interface TokenStore {
  get(): string | null;
  set(token: string | null): void;
}
/** Токен живёт до закрытия вкладки: на общем компьютере следующий человек чужих записей не увидит. */
const tabStore: TokenStore = {
  get: () => {
    try {
      return sessionStorage.getItem(TOKEN);
    } catch {
      return memory;
    }
  },
  set: (v) => {
    memory = v;
    try {
      if (v) sessionStorage.setItem(TOKEN, v);
      else sessionStorage.removeItem(TOKEN);
    } catch {
      // Хранилище запрещено настройками браузера: сеанс живёт до обновления страницы.
    }
  },
};
let memory: string | null = null;

/** Сервер отдаёт время в UTC, экраны ждут время клиники. */
const local = <T extends { start: string }>(x: T): T => ({ ...x, start: addMinutes(x.start, 0) });
export const byId = (id: string) => ({ params: { path: { id } } });

/** Кто подключается: от этого зависят срок сеанса и пометка «сайт» или «приложение» у персонала. */
export interface CabinetClient {
  client: 'site' | 'mobile';
  store: TokenStore;
}

/** Клиент публичного фасада от имени вошедшего пациента. */
export function patientHttp(baseUrl: string, onSignedOut: () => void, store: TokenStore) {
  // Сеанс в заголовке: cookie не нужны, и сервер их с чужого сайта не принимает.
  const http = createApiClient(baseUrl, 'omit');
  http.use({
    onRequest({ request }) {
      const token = store.get();
      if (token) request.headers.set('Authorization', `Bearer ${token}`);
      return request;
    },
    onResponse({ response }) {
      if (response.status !== 401 || !store.get()) return;
      store.set(null);
      onSignedOut();
    },
  });
  return http;
}

export function httpCabinetApi(baseUrl: string, onSignedOut: () => void, { client, store }: CabinetClient = { client: 'site', store: tabStore }): CabinetApi {
  const http = patientHttp(baseUrl, onSignedOut, store);
  const visit = <T extends { start: string; end: string }>(a: T): T => ({ ...local(a), end: addMinutes(a.end, 0) });

  return {
    async info() {
      const i = await call(http.GET('/api/public/v1/info'));
      return { ...i, now: addMinutes(i.now, 0), clinicPhone: maskPhone(i.clinicPhone) };
    },
    async session() {
      if (!store.get()) return { stage: 'guest' };
      try {
        const { phone, people } = await call(http.GET('/api/public/v1/me'));
        return people.length > 0 ? { stage: 'ready', phone: maskPhone(phone), people } : { stage: 'phone', phone: maskPhone(phone) };
      } catch (e) {
        if (!store.get()) return { stage: 'guest' };
        throw e;
      }
    },
    sendCode: (phone, consent) => call(http.POST('/api/public/v1/auth/otp', { body: { phone, consent } })),
    async verifyCode(phone, code) {
      store.set((await call(http.POST('/api/public/v1/auth/otp/verify', { body: { phone, code, client } }))).token);
    },
    identify: (birthDate) => call(http.POST('/api/public/v1/me/identify', { body: { birthDate } })),
    addPerson: (input) => call(http.POST('/api/public/v1/me/people', { body: input })),
    async signOut() {
      // Даже без связи на этом устройстве записи должны закрыться.
      await call(http.POST('/api/public/v1/auth/logout')).catch(() => undefined);
      store.set(null);
    },
    visits: async (id) => (await call(http.GET('/api/public/v1/me/people/{id}/appointments', byId(id)))).map(visit),
    slots: async (query) => (await call(http.GET('/api/public/v1/slots', { params: { query } }))).map((d) => ({ ...d, slots: d.slots.map(local) })),
    book: async ({ personId, ...body }) => visit(await call(http.POST('/api/public/v1/me/people/{id}/appointments', { ...byId(personId), body }))),
    move: (id, slot, version) => call(http.PATCH('/api/public/v1/me/appointments/{id}', { ...byId(id), body: { slot, version } })),
    confirm: (id, version) => call(http.POST('/api/public/v1/me/appointments/{id}/confirm', { ...byId(id), body: { version } })),
    requestCancel: (id, version) => call(http.POST('/api/public/v1/me/appointments/{id}/cancel-request', { ...byId(id), body: { version } })),
  };
}
