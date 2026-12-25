import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import { addDays, addMinutes } from '../../domain/time';
import type { MiniMisApi, NewAppointmentInput } from '../contract';

/** Правила записи, одинаковые в демо и на сервере (backend/test/api/schedule.test.ts). */
const TODAY = '2027-02-08';
let api: MiniMisApi;
let slot: { roomId: string; start: string };
let input: NewAppointmentInput;
const activeComplaints = async () => (await api.patientSummary('p-volkova')).patient.complaints.filter((c) => c.status === 'active');
const requested = async () => (await api.day(TODAY)).appointments.find((a) => a.patientId === 'p-volkova' && a.cancelRequestedAt)!;

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  m.setMockViewer({ name: 'admin', permissions: ROLE_PERMISSIONS.admin });
  const days = await api.freeDays({ from: addDays(TODAY, 1), to: addDays(TODAY, 14), durationMin: 30 });
  slot = days.find((d) => d.slots.length > 0)!.slots[0];
  const dir = await api.directory();
  const service = dir.services.find((x) => !x.archived)!;
  input = { patientId: 'p-volkova', roomId: slot.roomId, start: slot.start, durationMin: 30, serviceIds: [service.id], title: service.name, source: dir.leadSources[0] };
});

describe('Правила записи', () => {
  it('задним числом визит не создать и не перенести', async () => {
    const past = addMinutes(slot.start, -30 * 24 * 60);
    await expect(api.createAppointment({ ...input, start: past })).rejects.toMatchObject({ code: 'PAST_DATE' });
    const a = await api.createAppointment(input);
    await expect(api.reschedule(a.id, a.roomId, past, 30, a.version, 'Другое')).rejects.toMatchObject({ code: 'PAST_DATE' });
  });

  it('перенос на другое время закрывает просьбу об отмене', async () => {
    const a = await requested();
    await api.reschedule(a.id, slot.roomId, slot.start, 30, a.version, 'Другое');
    expect((await api.appointment(a.id)).cancelRequestedAt).toBeUndefined();
  });

  it('просьбу об отмене обрабатывают один раз', async () => {
    const a = await requested();
    await api.resolveCancelRequest(a.id, true);
    await expect(api.resolveCancelRequest(a.id, false)).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    expect((await api.appointment(a.id)).status).toBe('cancelled');
  });

  it('«Не пришёл» — только после начала визита, «Завершён» — только закрытием приёма', async () => {
    const a = await api.createAppointment(input);
    await expect(api.setStatus(a.id, 'no_show', a.version)).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    await expect(api.setStatus(a.id, 'completed', a.version)).rejects.toMatchObject({ code: 'USE_CLOSE_ENCOUNTER' });
  });

  it('после отмены жалоба остаётся с пациентом и переходит на следующий визит', async () => {
    const a = await api.createAppointment({ ...input, complaint: { text: 'Болит зуб снизу' } });
    const mine = async () => (await activeComplaints()).find((c) => c.text === 'Болит зуб снизу');
    expect((await mine())?.appointmentId).toBe(a.id);
    await api.setStatus(a.id, 'cancelled', a.version, 'Другое');
    expect(await mine()).toMatchObject({ status: 'active', appointmentId: undefined });
  });

  it('из одной строки листа ожидания записывают один раз', async () => {
    const w = await api.addToWaitlist({ patientId: 'p-volkova', specialty: 'терапевт', periodFrom: TODAY, periodTo: addDays(TODAY, 7) });
    await api.createAppointment({ ...input, waitlistId: w.id });
    await expect(api.createAppointment({ ...input, start: addMinutes(slot.start, 24 * 60), waitlistId: w.id })).rejects.toMatchObject({ code: 'WAITLIST_CLOSED' });
    await expect(api.removeFromWaitlist(w.id, 'Другое')).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });
});
