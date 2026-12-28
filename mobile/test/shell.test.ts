import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import { csp, serverOf } from '../server';
import { openSession, type Vault } from '../src/session';
import { isOlder } from '../src/version';

const phone = (saved?: string) => {
  const keys = new Map<string, string>(saved ? [['session', saved]] : []);
  const marks = new Map<string, string>();
  const vault: Vault = { get: async (k) => keys.get(k) ?? null, set: async (k, v) => void keys.set(k, v), remove: async (k) => keys.delete(k) };
  const open = () => openSession(vault, { getItem: (k) => marks.get(k) ?? null, setItem: (k, v) => void marks.set(k, v) });
  return { keys, marks, vault, open };
};

it('сеанс переживает перезапуск, но не переустановку приложения', async () => {
  const p = phone();
  (await p.open()).set('t1');
  await vi.waitFor(() => expect(p.keys.get('session')).toBe('t1'));
  expect((await p.open()).get()).toBe('t1');
  p.marks.clear();
  expect((await p.open()).get()).toBeNull();
  expect(p.keys.size).toBe(0);
});

it('выход сразу после входа не оставляет токен в телефоне', async () => {
  const p = phone();
  const slow = p.vault.set;
  p.vault.set = async (k, v) => {
    await new Promise((r) => setTimeout(r, 20));
    await slow(k, v);
  };
  const s = await p.open();
  s.set('t1');
  s.set(null);
  expect(s.get()).toBeNull();
  await new Promise((r) => setTimeout(r, 40));
  expect(p.keys.size).toBe(0);
});

it('испорченное хранилище не мешает войти заново', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const p = phone('t1');
  p.marks.set('minimis-installed', '1');
  p.vault.get = () => Promise.reject(new Error('ключ потерян'));
  const s = await p.open();
  expect(s.get()).toBeNull();
  s.set('t2');
  expect(s.get()).toBe('t2');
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
