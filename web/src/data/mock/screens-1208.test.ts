import { describe, expect, it } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import { addDays, clinicIso } from '../../domain/time';
import type { RoleCode } from '../../domain/types';
import { DEMO_TODAY } from './fixtures';
import { mockApi as api, setMockViewer } from './mockApi';

const as = (role: RoleCode, name: string = role) => setMockViewer({ name, permissions: ROLE_PERMISSIONS[role], doctorId: 'd-orlova' });
const farDay = addDays(DEMO_TODAY, 9); // вторник, смены есть, демо-визитов нет

describe('Замечания 08.12: жалобы, маркеры, лист ожидания, загрузка', () => {
  it('жалоба при записи: выделяет пациента, попадает в дневник и закрывается с приёмом', async () => {
    as('admin', 'Иванова А.');
    const a = await api.createAppointment({
      patientId: 'p-fedorov',
      roomId: 'r1',
      start: clinicIso(farDay, 9 * 60),
      durationMin: 30,
      serviceIds: ['k-01'],
      title: 'Консультация и осмотр',
      source: 'Звонок',
      complaint: { text: 'Острая боль справа' },
    });
    const v = await api.appointment(a.id);
    expect(v.activeComplaint).toEqual({ text: 'Острая боль справа' });
    expect(v.markers[0]).toBe('complaint');

    const list = await api.searchPatients('');
    expect(list.find((x) => x.id === 'p-fedorov')?.activeComplaint?.text).toBe('Острая боль справа');

    await api.acknowledgeScript(a.id, 1);
    await api.setStatus(a.id, 'arrived', v.version);

    as('doctor', 'Орлова Т. А.');
    const { planId } = await api.startVisit(a.id, { kind: 'new', title: 'Острая боль' });
    const { items, version } = await api.plan(planId);
    await api.agreePlan(planId, version);
    const enc = await api.encounter(a.id);
    expect(enc.encounter.complaints).toBe('Острая боль справа');
    await api.closeEncounter({
      appointmentId: a.id,
      encounter: { ...enc.encounter, treatment: 'Осмотр', diagnoses: [{ code: 'K02.1', name: 'Кариес дентина' }] },
      services: [{ serviceId: items[0].serviceId, name: items[0].name, qty: 1, priceKop: items[0].priceKop, source: 'plan', sourceNote: '', planItemId: items[0].id }],
    });
    as('admin');
    const after = await api.patientSummary('p-fedorov');
    expect(after.patient.complaints.find((c) => c.text === 'Острая боль справа')?.status).toBe('resolved');
    expect(after.markers).not.toContain('complaint');
  });

  it('системный маркер вручную не ставится, ручной — ставится', async () => {
    as('admin');
    await expect(api.setMarkers('p-titov', ['debt'])).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.setMarkers('p-titov', ['vip', 'mobility']);
    expect((await api.patientSummary('p-titov')).markers).toEqual(expect.arrayContaining(['vip', 'mobility']));
    as('doctor');
    await expect(api.setMarkers('p-titov', [])).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('лист ожидания: по дате, специализация обязательна, запись закрывает строку', async () => {
    as('admin');
    const wl = await api.waitlist();
    expect(wl.map((w) => w.date)).toEqual([...wl.map((w) => w.date)].sort());
    expect(wl[0]).not.toHaveProperty('urgency');
    expect(wl.find((w) => w.id === 'w-1')?.doctorName).toBe('Новиков Д. Р.');
    await api.moveWaitlistDate('w-1', farDay);
    expect((await api.waitlist()).find((w) => w.id === 'w-1')?.date).toBe(farDay);
    await expect(api.moveWaitlistDate('w-1', addDays(DEMO_TODAY, -1))).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      api.addToWaitlist({ patientId: 'p-zaitsev', taskType: 'Первичный приём', specialty: 'хирург', doctorId: 'd-orlova', date: DEMO_TODAY }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    await api.createAppointment({
      patientId: 'p-orlov',
      roomId: 'r2',
      start: clinicIso(farDay, 18 * 60),
      durationMin: 30,
      serviceIds: ['k-02'],
      title: 'Консультация хирурга',
      source: 'Звонок',
      waitlistId: 'w-1',
    });
    expect((await api.waitlist()).some((w) => w.id === 'w-1')).toBe(false);
    await expect(api.moveWaitlistDate('w-1', farDay)).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });

  it('загрузка месяца считает только визиты, держащие слот, и учитывает фильтр', async () => {
    as('admin');
    const all = await api.load(DEMO_TODAY, DEMO_TODAY, {});
    const surg = await api.load(DEMO_TODAY, DEMO_TODAY, { specialty: 'хирург' });
    expect(all[0].shiftMin).toBe(24 * 60);
    expect(surg[0].shiftMin).toBe(12 * 60);
    expect(surg[0].visits).toBeLessThanOrEqual(all[0].visits);
    const sunday = await api.load(addDays(DEMO_TODAY, 6), addDays(DEMO_TODAY, 6), {});
    expect(sunday[0].shiftMin).toBe(0);
  });
});
