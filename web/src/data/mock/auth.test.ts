import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me, MiniMisApi } from '../contract';
import { DEMO_PASSWORD } from './staffFixtures';

let api: MiniMisApi;
let use: (me: Me) => void;

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  use = m.setMockViewer;
  use(await api.login('gromova.v', DEMO_PASSWORD));
});

/** Те же правила на сервере проверяет backend/test/api/auth.test.ts. */
describe('Вход', () => {
  it('созданный сотрудник входит с временным паролем и обязан его сменить', async () => {
    const issued = await api.createEmployee(
      { lastName: 'Щукина', firstName: 'Юлия', middleName: '', position: 'admin', phone: '+7 900 000-66-01' },
      { login: 'schukina.yu', roles: ['admin', 'assistant'] },
    );
    const me = await api.login('schukina.yu', issued!.password);
    expect(me).toMatchObject({ name: 'Щукина Ю.', mustChangePassword: true });
    expect(me.permissions).toEqual(expect.arrayContaining(['payment.create', 'materials.manage']));
    use(me);
    await expect(api.changePassword(issued!.password, 'короткий')).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.changePassword(issued!.password, 'новый-пароль-1');
    expect(await api.login('schukina.yu', 'новый-пароль-1')).toMatchObject({ mustChangePassword: false });
    await expect(api.login('schukina.yu', issued!.password)).rejects.toMatchObject({ code: 'LOGIN_FAILED' });
  });

  it('пять неверных паролей закрывают вход, сброс пароля открывает', async () => {
    for (let i = 0; i < 5; i++) await expect(api.login('ivanova.a', 'мимо')).rejects.toMatchObject({ code: 'LOGIN_FAILED' });
    await expect(api.login('ivanova.a', DEMO_PASSWORD)).rejects.toMatchObject({ code: 'LOGIN_LOCKED' });
    const { password } = await api.resetPassword('u-ivanova');
    await expect(api.login('ivanova.a', password)).resolves.toMatchObject({ mustChangePassword: true });
  });

  it('заблокированный узнаёт причину отказа, только если знает пароль', async () => {
    await expect(api.login('rybakov.o', 'мимо')).rejects.toMatchObject({ code: 'LOGIN_FAILED' });
    await expect(api.login('rybakov.o', DEMO_PASSWORD)).rejects.toMatchObject({ code: 'LOGIN_BLOCKED' });
  });

  it('свой пароль сбросом не меняют', async () => {
    await expect(api.resetPassword('u-gromova')).rejects.toMatchObject({ code: 'SELF' });
  });
});
