import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import type { MiniMisApi } from '../contract';

let api: MiniMisApi;
let as: (role: RoleCode) => void;
const wait = { taskType: 'Перенос отменённого визита', specialty: 'терапевт', doctorId: 'd-orlova', date: '2027-02-10' };
const volkova = async () => (await api.day('2027-02-08')).appointments.find((a) => a.patientId === 'p-volkova' && a.cancelRequestedAt)!;

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  as = (role) => m.setMockViewer({ name: role, permissions: ROLE_PERMISSIONS[role] });
});

describe('Отмена визита с переносом в лист ожидания', () => {
  it.each(['admin', 'operator', 'manager'] as RoleCode[])('%s: визит отменён, в листе тема и дата из визита', async (role) => {
    as(role);
    const a = await volkova();
    await api.setStatus(a.id, 'cancelled', a.version, 'Просьба пациента', { ...wait, note: 'После 18:00' });
    expect(await api.appointment(a.id)).toMatchObject({ status: 'cancelled', cancelReason: 'Просьба пациента', cancelRequestedAt: undefined });
    expect((await api.waitlist()).find((w) => w.patientId === 'p-volkova')).toMatchObject({
      ...wait,
      note: 'После 18:00',
      createdBy: role,
      cancelledVisit: { appointmentId: a.id, title: a.title, start: a.start },
    });
  });

  it('без отметки лист не меняется', async () => {
    as('admin');
    const before = (await api.waitlist()).length;
    const a = await volkova();
    await api.setStatus(a.id, 'cancelled', a.version, 'Другое');
    expect(await api.waitlist()).toHaveLength(before);
  });

  it('если в лист внести нельзя, визит остаётся в силе', async () => {
    as('admin');
    const a = await volkova();
    const attempt = (w: typeof wait) => api.setStatus(a.id, 'cancelled', a.version, 'Другое', w);
    await expect(attempt({ ...wait, date: '2027-02-01' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(attempt({ ...wait, specialty: 'хирург' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.addToWaitlist({ patientId: 'p-volkova', ...wait });
    await expect(attempt(wait)).rejects.toMatchObject({ code: 'ALREADY_WAITING' });
    expect(await api.appointment(a.id)).toMatchObject({ status: a.status, version: a.version });
    expect((await api.waitlist()).filter((w) => w.patientId === 'p-volkova')).toHaveLength(1);
  });
});
