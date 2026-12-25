import { useSyncExternalStore } from 'react';
import { ApiError, type MiniMisApi } from './contract';

/** Связь с сервером клиники: о ней судим по ответам на обычные запросы экранов. */
interface Connection {
  online: boolean;
  /** Когда сервер последний раз ответил. */
  lastOkAt: string;
}

let state: Connection = { online: true, lastOkAt: new Date().toISOString() };
const listeners = new Set<() => void>();
const set = (online: boolean) => {
  const flipped = state.online !== online;
  state = { online, lastOkAt: online ? new Date().toISOString() : state.lastOkAt };
  if (flipped) for (const fn of listeners) fn();
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** Сервер не ответил. Уже загруженные данные при этом остаются верными на прошлую минуту. */
export const isLost = (e: unknown) => e instanceof ApiError && (e.code === 'OFFLINE' || e.code === 'SERVER');

/** Ошибка, после которой экран показывать нельзя: нет прав, запись не найдена. Обрыв связи к таким не относится. */
export const fatal = (e: unknown) => Boolean(e) && !isLost(e);

export const connection = () => state;
export const useConnection = () => useSyncExternalStore(subscribe, connection);
export const useOnline = () => useConnection().online;

/** Любой ответ сервера, даже отказ, означает, что связь есть. */
export function watchConnection(api: MiniMisApi): MiniMisApi {
  return new Proxy(api, {
    get(target, name) {
      const fn = Reflect.get(target, name) as unknown;
      if (typeof fn !== 'function') return fn;
      return async (...args: unknown[]) => {
        try {
          const result: unknown = await fn(...args);
          set(true);
          return result;
        } catch (e) {
          // «Раздел не подключён» отвечает сам клиент: о связи это ничего не говорит.
          if (!(e instanceof ApiError && e.code === 'NOT_CONNECTED')) set(!isLost(e));
          throw e;
        }
      };
    },
  });
}
