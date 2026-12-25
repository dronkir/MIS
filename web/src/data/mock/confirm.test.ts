import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import type { MiniMisApi } from '../contract';

let api: MiniMisApi;
let as: (role: RoleCode) => void;
const visit = async (patientId: string, status: string) =>
  (await api.day('2027-02-08')).appointments.find((a) => a.patientId === patientId && a.status === status)!;

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  as = (role) => m.setMockViewer({ name: role, permissions: ROLE_PERMISSIONS[role] });
  as('admin');
});

describe('Подтверждение записи из журнала', () => {
  it.each(['admin', 'operator', 'manager'] as RoleCode[])('%s подтверждает и снимает отметку; видно, кто и когда', async (role) => {
    as(role);
    const a = await visit('p-popova', 'booked');
    await api.setStatus(a.id, 'confirmed', a.version);
    let v = await api.appointment(a.id);
    expect(v).toMatchObject({ status: 'confirmed', confirmedBy: role });
    expect(v.confirmedAt).toBeTruthy();
    await api.setStatus(a.id, 'booked', v.version);
    v = await api.appointment(a.id);
    expect(v.status).toBe('booked');
    expect(v.confirmedAt).toBeUndefined();
    expect(v.confirmedBy).toBeUndefined();
  });

  it.each(['doctor', 'assistant'] as RoleCode[])('%s подтвердить не может', async (role) => {
    as(role);
    const a = await visit('p-popova', 'booked');
    await expect(api.setStatus(a.id, 'confirmed', a.version)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('ответ «Пациент придёт» на запрос отмены подтверждает визит', async () => {
    const a = await visit('p-volkova', 'booked');
    expect(a.cancelRequestedAt).toBeTruthy();
    await api.resolveCancelRequest(a.id, false);
    const v = await api.appointment(a.id);
    expect(v).toMatchObject({ status: 'confirmed', confirmedBy: 'admin' });
    expect(v.cancelRequestedAt).toBeUndefined();
  });

  it('перенос на другое время сбрасывает подтверждение, смена длительности — нет', async () => {
    const a = await visit('p-fedorov', 'confirmed');
    await api.reschedule(a.id, a.roomId, a.start, 30, a.version, 'Другое');
    let v = await api.appointment(a.id);
    expect(v.status).toBe('confirmed');
    await api.reschedule(a.id, 'r1', '2027-02-08T17:30:00+03:00', 30, v.version, 'Просьба пациента');
    v = await api.appointment(a.id);
    expect(v.status).toBe('booked');
    expect(v.confirmedAt).toBeUndefined();
  });

  it('после начала визита подтверждение не меняется', async () => {
    const { canChangeConfirmation } = await import('../../domain/appointment');
    const all = () => true;
    const start = '2027-02-08T12:00:00+03:00';
    expect(canChangeConfirmation({ status: 'booked', start }, '2027-02-08T11:55:00+03:00', all)).toBe(true);
    expect(canChangeConfirmation({ status: 'booked', start }, start, all)).toBe(false);
    expect(canChangeConfirmation({ status: 'arrived', start }, '2027-02-08T11:55:00+03:00', all)).toBe(false);
  });
});
