import { ApiError, type MiniMisApi } from '../contract';

let down = false;
/** Переключатель «Демо: нет связи»: показывает, как экраны ведут себя при обрыве. */
export const setDemoOffline = (value: boolean) => void (down = value);

export function withDemoNetwork(api: MiniMisApi): MiniMisApi {
  return new Proxy(api, {
    get(target, name) {
      const fn = Reflect.get(target, name) as unknown;
      if (typeof fn !== 'function') return fn;
      return (...args: unknown[]) => (down ? Promise.reject(new ApiError('OFFLINE', 'Нет связи с сервером клиники. Проверьте сеть и повторите.')) : fn(...args));
    },
  });
}
