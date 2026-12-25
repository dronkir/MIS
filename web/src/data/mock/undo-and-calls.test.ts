import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import type { MiniMisApi } from '../contract';

let api: MiniMisApi;
let as: (role: RoleCode) => void;
const today = async () => (await api.day('2027-02-08')).appointments;

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  as = (role) => m.setMockViewer({ name: role, permissions: ROLE_PERMISSIONS[role] });
  as('admin');
});

describe('Возврат ошибочной отметки', () => {
  it('«Пришёл» снимает администратор, оператор не может, подтверждение остаётся', async () => {
    const a = (await today()).find((x) => x.status === 'confirmed' && x.start > '2027-02-08')!;
    await api.setStatus(a.id, 'arrived', a.version);
    as('operator');
    await expect(api.setStatus(a.id, 'booked', a.version + 1)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    as('admin');
    await api.setStatus(a.id, 'booked', a.version + 1);
    const v = await api.appointment(a.id);
    expect(v.arrivedAt).toBeUndefined();
    expect(v.status).toBe(a.confirmedAt ? 'confirmed' : 'booked');
  });

  it('начатый приём назад не вернуть', async () => {
    const a = (await today()).find((x) => x.status === 'in_chair')!;
    await expect(api.setStatus(a.id, 'booked', a.version)).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });

  it('«Не пришёл» возвращается, пока время свободно', async () => {
    const a = (await today()).find((x) => x.status === 'no_show')!;
    await api.setStatus(a.id, 'booked', a.version);
    expect(['booked', 'confirmed']).toContain((await api.appointment(a.id)).status);
  });
});

describe('Итог звонка', () => {
  it('недозвон остаётся в списке, перезвон уходит до своей даты, отказ требует причину', async () => {
    const [r] = await api.recalls();
    expect(r!.patientPhone).toMatch(/^\+7/);
    await api.logRecall(r!.id, 'no_answer');
    expect((await api.recalls())[0]!.attempts).toMatchObject([{ outcome: 'no_answer', by: 'admin' }]);
    await expect(api.logRecall(r!.id, 'declined')).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(api.logRecall(r!.id, 'call_later', '2027-02-08')).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.logRecall(r!.id, 'call_later', '2027-02-10');
    expect(await api.recalls()).toHaveLength(0);
  });
});
