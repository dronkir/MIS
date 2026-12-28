import type { TokenStore } from '../../web/src/data/http/cabinetApi';

const KEY = 'session';
const INSTALLED = 'minimis-installed';

/** Связка ключей iPhone или хранилище ключей Android. */
export interface Vault {
  get(key: string): Promise<unknown>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<unknown>;
}

/**
 * Токен читается один раз при запуске и дальше живёт в памяти: экраны спрашивают его синхронно.
 * marks — обычное хранилище приложения, оно стирается вместе с приложением.
 */
export async function openSession(vault: Vault, marks: Pick<Storage, 'getItem' | 'setItem'>): Promise<TokenStore> {
  let token: string | null = null;
  try {
    // Связка ключей iPhone переживает удаление приложения: новый владелец телефона увидел бы чужие визиты.
    if (!marks.getItem(INSTALLED)) await vault.remove(KEY);
    else token = ((await vault.get(KEY)) as string | null) || null;
    marks.setItem(INSTALLED, '1');
  } catch (e) {
    // Ключи Android теряются, например, при смене способа блокировки экрана. Пациент войдёт заново.
    console.warn('Сеанс не прочитан', e);
  }
  // Записи идут по очереди: выход сразу после входа не должен оставить токен в хранилище.
  let queue = Promise.resolve<unknown>(undefined);
  return {
    get: () => token,
    set: (v) => {
      token = v;
      queue = queue.then(() => (v ? vault.set(KEY, v) : vault.remove(KEY))).catch((e: unknown) => console.warn('Сеанс не сохранён', e));
    },
  };
}
