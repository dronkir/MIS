import { beforeEach, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import type { MiniMisApi } from '../contract';

let api: MiniMisApi;
let as: (role: RoleCode) => void;

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  as = (role) => m.setMockViewer({ name: role, permissions: ROLE_PERMISSIONS[role] });
  as('manager');
});

it('телевизор подключается кодом один раз и показывает табло без сотрудника', async () => {
  const { code } = await api.createDevice('board', 'Телевизор в холле');
  as('operator');
  await expect(api.board()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  await api.connectDevice(code);
  expect(await api.thisDevice()).toEqual({ kind: 'board', name: 'Телевизор в холле' });
  expect((await api.board()).rooms).toHaveLength(2);
  await expect(api.connectDevice(code)).rejects.toMatchObject({ code: 'WRONG_CODE' });
});

it('отключённое устройство сразу теряет доступ', async () => {
  const { id, code } = await api.createDevice('board', 'Телевизор');
  await api.connectDevice(code);
  expect(await api.devices()).toMatchObject([{ connected: true, online: true }]);
  await api.revokeDevice(id);
  expect(await api.thisDevice()).toBeNull();
  as('operator');
  await expect(api.board()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
});

it('перебор гасит код, новый код работает', async () => {
  const { id, code } = await api.createDevice('board', 'Телевизор');
  const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
  for (let i = 0; i < 10; i++) await expect(api.connectDevice(wrong)).rejects.toMatchObject({ code: 'WRONG_CODE' });
  await expect(api.connectDevice(code)).rejects.toMatchObject({ code: 'WRONG_CODE' });
  await api.connectDevice((await api.newDeviceCode(id)).code);
  expect(await api.thisDevice()).not.toBeNull();
});

it('устройствами управляет только управляющая', async () => {
  for (const role of ['admin', 'operator', 'doctor', 'assistant'] as RoleCode[]) {
    as(role);
    await expect(api.devices()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(api.createDevice('board', 'x')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  }
});
