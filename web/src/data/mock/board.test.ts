import { beforeEach, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import type { MiniMisApi } from '../contract';

let api: MiniMisApi;
let as: (role: RoleCode, doctorId?: string) => void;
const visit = async (patientId: string) => (await api.day('2027-02-08')).appointments.find((a) => a.patientId === patientId)!;
const room = async (id: string) => (await api.board()).rooms.find((r) => r.id === id)!;

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  as = (role, doctorId) => m.setMockViewer({ name: role, doctorId, permissions: ROLE_PERMISSIONS[role] });
  as('admin');
});

it('в ответе табло нет ни одного сведения о пациентах и услугах', async () => {
  const a = await visit('p-sokolov');
  await api.invite(a.id, a.version);
  const answer = JSON.stringify(await api.board());
  const day = await api.day('2027-02-08');
  for (const x of day.appointments) {
    for (const secret of [x.patientFullName, x.patientShortName, x.patientPhone, x.patientId, x.title, `"${x.id}"`]) expect(answer).not.toContain(secret);
  }
});

it('приглашение появляется, повторяется с новым сигналом и снимается', async () => {
  let a = await visit('p-sokolov');
  await api.invite(a.id, a.version);
  const first = (await room('r1')).now;
  expect(first).toMatchObject({ kind: 'invite', start: a.start });

  a = await visit('p-sokolov');
  await api.invite(a.id, a.version);
  const second = (await room('r1')).now;
  expect(second.kind === 'invite' && first.kind === 'invite' && second.seq > first.seq).toBe(true);

  a = await visit('p-sokolov');
  await api.cancelInvite(a.id, a.version);
  expect((await room('r1')).now.kind).toBe('waiting');
});

it('снятая отметка «Пришёл» убирает и приглашение', async () => {
  let a = await visit('p-sokolov');
  await api.invite(a.id, a.version);
  a = await visit('p-sokolov');
  await api.setStatus(a.id, 'booked', a.version);
  expect((await room('r1')).now.kind).toBe('waiting');
  expect((await visit('p-sokolov')).called).toBeUndefined();
});

it('приглашает администратор или лечащий врач, остальные нет', async () => {
  const a = await visit('p-sokolov');
  as('doctor', 'd-zhukova');
  await expect(api.invite(a.id, a.version)).rejects.toMatchObject({ code: 'NOT_TREATING_DOCTOR' });
  for (const role of ['operator', 'assistant'] as RoleCode[]) {
    as(role, 'd-orlova');
    await expect(api.invite(a.id, a.version)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(api.board()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  }
  as('doctor', 'd-orlova');
  await api.invite(a.id, a.version);
});

it('в занятый кабинет, без отметки «Пришёл» и без документов пригласить нельзя', async () => {
  const notArrived = await visit('p-krylova');
  await expect(api.invite(notArrived.id, notArrived.version)).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  await api.setStatus(notArrived.id, 'arrived', notArrived.version);
  const busy = await visit('p-krylova');
  await expect(api.invite(busy.id, busy.version)).rejects.toMatchObject({ code: 'ROOM_BUSY' });

  const first = await visit('p-lebedev');
  await api.setStatus(first.id, 'arrived', first.version);
  await expect(api.invite(first.id, first.version + 1)).rejects.toMatchObject({ code: 'DOCS_NOT_READY' });
});
