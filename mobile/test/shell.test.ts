import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import { csp, serverOf } from '../server';
import { openSafe, type Vault } from '../src/vault';
import { isOlder } from '../src/version';

const phone = () => {
  const keys = new Map<string, string>();
  const marks = new Map<string, string>();
  const vault: Vault = { get: async (k) => keys.get(k) ?? null, set: async (k, v) => void keys.set(k, v), remove: async (k) => keys.delete(k) };
  const open = () => openSafe(vault, { getItem: (k) => marks.get(k) ?? null, setItem: (k, v) => void marks.set(k, v) });
  return { keys, marks, vault, open };
};
const signedIn = async (p = phone()) => {
  const safe = await p.open();
  safe.session.set('t1');
  await safe.pin.setPin('1234');
  return p;
};

it('сеанс и код переживают перезапуск, но не переустановку приложения', async () => {
  const p = await signedIn();
  const again = await p.open();
  expect([again.session.get(), await again.pin.hasPin()]).toEqual(['t1', true]);
  p.marks.clear();
  const fresh = await p.open();
  expect([fresh.session.get(), await fresh.pin.hasPin(), p.keys.size]).toEqual([null, false, 0]);
});

it('сеанс без кода после перезапуска закрыт: иначе код придумал бы тот, кто взял телефон', async () => {
  const p = phone();
  (await p.open()).session.set('t1');
  await vi.waitFor(() => expect(p.keys.size).toBe(1));
  expect((await p.open()).session.get()).toBeNull();
  expect(p.keys.size).toBe(0);
});

it('попытки ввода кода не возвращаются после перезапуска', async () => {
  const p = await signedIn();
  for (let left = 4; left >= 2; left--) expect(await (await p.open()).pin.checkPin('0000')).toEqual({ ok: false, left });
  const { pin } = await p.open();
  expect(await pin.checkPin('1234')).toEqual({ ok: true, left: 5 });
  for (let i = 0; i < 5; i++) await pin.checkPin('0000');
  expect(await pin.checkPin('1234')).toEqual({ ok: false, left: 0 });
  expect(await (await p.open()).pin.pinAttemptsLeft()).toBe(0);
});

it('смена кода выключает вход по лицу и отпечатку', async () => {
  const p = await signedIn();
  const safe = await p.open();
  await safe.biometrics.set(true);
  expect((await p.open()).biometrics.on()).toBe(true);
  await safe.pin.setPin('4321');
  expect((await p.open()).biometrics.on()).toBe(false);
});

it('выход сразу после входа не оставляет токен в телефоне', async () => {
  const p = phone();
  const slow = p.vault.set;
  p.vault.set = async (k, v) => {
    await new Promise((r) => setTimeout(r, 20));
    await slow(k, v);
  };
  const { session } = await p.open();
  session.set('t1');
  session.set(null);
  expect(session.get()).toBeNull();
  await new Promise((r) => setTimeout(r, 40));
  expect(p.keys.size).toBe(0);
});

it('испорченное хранилище не мешает войти заново', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const p = await signedIn();
  p.vault.get = () => Promise.reject(new Error('ключ потерян'));
  const { session } = await p.open();
  expect(session.get()).toBeNull();
  session.set('t2');
  expect(session.get()).toBe('t2');
  expect(warn).toHaveBeenCalled();
});

it('сборка для магазина не проходит без https-адреса сервера', () => {
  expect(() => serverOf('release', undefined)).toThrow('MINIMIS_SERVER');
  expect(() => serverOf('release', 'http://localhost:3000')).toThrow('https');
  expect(() => serverOf('production', 'http://10.0.0.5:3000')).toThrow('https');
  expect(() => serverOf('release', 'https://api.example.ru/api')).toThrow('без пути');
  expect(serverOf('release', 'https://api.example.ru/')).toBe('https://api.example.ru');
  expect(serverOf('production', '')).toBe('');
  expect(csp('https://api.example.ru')).toContain("connect-src 'self' https://api.example.ru;");
});

it('просьба обновиться появляется только у старых версий', () => {
  expect(isOlder('1.9.3', '1.10.0')).toBe(true);
  expect(isOlder('1.10', '1.10.0')).toBe(false);
  expect(isOlder('2.0.0', '1.10.0')).toBe(false);
  expect(isOlder('1.0.0', undefined)).toBe(false);
  expect(isOlder('1.0.0', 'скоро')).toBe(false);
});

it('версия в проекте iPhone совпадает с package.json: по ней решаем, устарело ли приложение', () => {
  const versions = readFileSync('ios/App/App.xcodeproj/project.pbxproj', 'utf8').match(/MARKETING_VERSION = [^;]+/g);
  expect(new Set(versions)).toEqual(new Set([`MARKETING_VERSION = ${pkg.version}`]));
});

it('на телефоне хранилище открывается, а запуск не зависает', async () => {
  // Capacitor ищет мост телефона при загрузке, поэтому сначала мост, потом модуль.
  const keys = new Map<string, unknown>();
  const methods = ['setSynchronizeKeychain', 'internalGetItem', 'internalSetItem', 'internalRemoveItem'];
  vi.resetModules();
  vi.stubGlobal('androidBridge', {});
  vi.stubGlobal('Capacitor', {
    PluginHeaders: [{ name: 'SecureStorage', methods: methods.map((name) => ({ name, rtype: 'promise' })) }],
    nativePromise: async (_: string, method: string, o: { prefixedKey: string; data?: string }) => {
      if (method === 'internalSetItem') keys.set(o.prefixedKey, o.data);
      return method === 'internalGetItem' ? { data: keys.get(o.prefixedKey) ?? null } : { success: keys.delete(method === 'internalRemoveItem' ? o.prefixedKey : '') };
    },
  });
  try {
    const { openVault } = await import('../src/device');
    const vault = await openVault();
    await vault.set('k', 'v');
    expect([[...keys.keys()], await vault.get('k')]).toEqual([['minimis_k'], 'v']);
  } finally {
    vi.unstubAllGlobals();
  }
});
