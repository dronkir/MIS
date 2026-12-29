import type { TokenStore } from '../../web/src/data/http/cabinetApi';
import { type AppDevice, PIN_ATTEMPTS } from '../../web/src/domain/app';

const SESSION = 'session';
const LOCK = 'lock';
const INSTALLED = 'minimis-installed';

/** Связка ключей iPhone или хранилище ключей Android: значения лежат зашифрованными. */
export interface Vault {
  get(key: string): Promise<unknown>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<unknown>;
}
interface Lock {
  pin: string;
  failures: number;
  biometrics: boolean;
}
export interface Safe {
  session: TokenStore;
  pin: Pick<AppDevice, 'hasPin' | 'setPin' | 'checkPin' | 'pinAttemptsLeft'>;
  biometrics: { on(): boolean; set(on: boolean): Promise<void> };
}

/**
 * Сеанс и ПИН-код. Читаются один раз при запуске, дальше живут в памяти: экраны спрашивают токен синхронно.
 * marks — обычное хранилище приложения, оно стирается вместе с приложением.
 */
export async function openSafe(vault: Vault, marks: Pick<Storage, 'getItem' | 'setItem'>): Promise<Safe> {
  let token: string | null = null;
  let lock: Lock | null = null;
  // Записи идут по очереди: выход сразу после входа не должен оставить токен в телефоне.
  let queue = Promise.resolve<unknown>(undefined);
  const write = (key: string, value: string | null) => {
    const done = queue.then(() => (value === null ? vault.remove(key) : vault.set(key, value)));
    queue = done.catch((e: unknown) => console.warn('Хранилище телефона не ответило', e));
    return done;
  };
  const saveLock = async (next: Lock | null) => {
    await write(LOCK, next && JSON.stringify(next));
    lock = next;
  };

  try {
    // Связка ключей iPhone переживает удаление приложения: новый владелец телефона увидел бы чужие визиты.
    if (marks.getItem(INSTALLED)) {
      const saved = (await vault.get(LOCK)) as string | null | undefined;
      lock = saved ? (JSON.parse(saved) as Lock) : null;
      // Сеанс без ПИН-кода не открываем: экран предложил бы придумать новый код тому, кто взял телефон.
      if (lock) token = ((await vault.get(SESSION)) as string | null | undefined) || null;
    }
  } catch (e) {
    // Ключи Android иногда теряются, например при смене блокировки экрана. Пациент войдёт заново по SMS.
    console.warn('Хранилище телефона не прочитано', e);
    lock = null;
  }
  if (!token) {
    lock = null;
    await Promise.allSettled([write(SESSION, null), write(LOCK, null)]);
  }
  marks.setItem(INSTALLED, '1');

  return {
    session: {
      get: () => token,
      set: (v) => {
        token = v;
        void write(SESSION, v).catch(() => undefined);
      },
    },
    pin: {
      hasPin: async () => lock !== null,
      setPin: (pin) => saveLock(pin === null ? null : { pin, failures: 0, biometrics: false }),
      async checkPin(pin) {
        if (!lock || lock.failures >= PIN_ATTEMPTS) return { ok: false, left: 0 };
        // Попытка записывается до ответа: закрыв приложение, её не вернуть.
        await saveLock({ ...lock, failures: lock.failures + 1 });
        const ok = pin === lock.pin;
        if (ok) await saveLock({ ...lock, failures: 0 });
        return { ok, left: PIN_ATTEMPTS - lock.failures };
      },
      pinAttemptsLeft: async () => PIN_ATTEMPTS - (lock?.failures ?? 0),
    },
    biometrics: {
      on: () => lock?.biometrics ?? false,
      set: async (on) => {
        if (lock) await saveLock({ ...lock, biometrics: on });
      },
    },
  };
}
