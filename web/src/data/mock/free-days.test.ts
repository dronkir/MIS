import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import { specialtyFor } from '../../domain/services';
import type { RoleCode } from '../../domain/types';
import type { MiniMisApi } from '../contract';
import { DEMO_NOW, DEMO_TODAY } from './fixtures';

let api: MiniMisApi;
let as: (role: RoleCode) => void;
const FEB = { from: '2027-02-01', to: '2027-02-28' };

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  as = (role) => m.setMockViewer({ name: role, permissions: ROLE_PERMISSIONS[role] });
  as('operator');
});

const one = async (date: string, durationMin: number, rest = {}) => (await api.freeDays({ from: date, to: date, durationMin, ...rest }))[0];
const book = (patientId: string, x: { roomId: string; start: string }, durationMin: number, serviceId = 'k-01') =>
  api.createAppointment({ patientId, roomId: x.roomId, start: x.start, durationMin, serviceIds: [serviceId], title: 'Консультация', source: 'Звонок' });

describe('Свободные дни для записи', () => {
  it('прошедшие дни, прошедшее время и выходные не предлагаются', async () => {
    const days = await api.freeDays({ ...FEB, durationMin: 30 });
    expect(days).toHaveLength(28);
    expect(days.filter((d) => d.date < DEMO_TODAY).every((d) => d.slots.length === 0)).toBe(true);
    expect(days.flatMap((d) => d.slots).every((x) => new Date(x.start) >= new Date(DEMO_NOW))).toBe(true);
    expect(days.find((d) => d.date === '2027-02-14')).toMatchObject({ working: false, slots: [], capacity: 0 });
  });

  it('любое предложенное время действительно можно занять', async () => {
    for (const [date, durationMin] of [[DEMO_TODAY, 30], ['2027-02-24', 55]] as const) {
      const d = await one(date, durationMin, { serviceIds: ['k-02'] });
      expect(d.slots.length).toBeGreaterThan(0);
      const last = d.slots.at(-1)!;
      await expect(book('p-ershov', last, durationMin, 'k-02')).resolves.toMatchObject({ doctorId: last.doctorId });
    }
  });

  it('занятое время исчезает, мест становится меньше; когда мест нет, день закрыт', async () => {
    const q = { doctorId: 'd-orlova' };
    let d = await one('2027-02-24', 60, q);
    // Смена 9–15: шесть визитов по часу, хотя начал визита больше.
    expect(d.capacity).toBe(6);
    expect(d.slots.length).toBeGreaterThan(6);
    for (let left = 5; left >= 0; left--) {
      await book('p-ershov', d.slots[0], 60);
      d = await one('2027-02-24', 60, q);
      expect(d.capacity).toBe(left);
    }
    expect(d).toMatchObject({ working: true, slots: [] });
  });

  it('фильтр по специализации и врачу', async () => {
    const surgeons = await one('2027-02-24', 30, { specialty: 'хирург' });
    expect(new Set(surgeons.slots.map((x) => x.doctorId))).toEqual(new Set(['d-zhukova', 'd-novikov']));
    const mine = await one('2027-02-24', 30, { doctorId: 'd-novikov' });
    expect(new Set(mine.slots.map((x) => x.doctorId))).toEqual(new Set(['d-novikov']));
  });

  it('при переносе визит не мешает сам себе, но прежнее время не предлагается', async () => {
    const [first] = (await one('2027-02-24', 60, { doctorId: 'd-orlova' })).slots;
    const a = await book('p-ershov', first, 60);
    const starts = (await one('2027-02-24', 60, { doctorId: 'd-orlova', movingId: a.id })).slots.map((x) => x.start);
    expect(starts).not.toContain('2027-02-24T09:00:00+03:00');
    expect(starts).toContain('2027-02-24T09:15:00+03:00');
  });

  it('визит короче услуги записать можно, длиннее нельзя ни при записи, ни при переносе', async () => {
    const [x] = (await one('2027-02-25', 90)).slots;
    await expect(book('p-ershov', x, 65)).rejects.toMatchObject({ code: 'VALIDATION', message: 'Не дольше 60 мин: больше услуга в прейскуранте не занимает.' });
    const a = await book('p-ershov', x, 30);
    await expect(api.reschedule(a.id, x.roomId, x.start, 90, a.version, 'Просьба пациента')).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.reschedule(a.id, x.roomId, x.start, 60, a.version, 'Просьба пациента');
  });

  it('в неутверждённом месяце записи нет', async () => {
    const march = await api.freeDays({ from: '2027-03-01', to: '2027-03-31', durationMin: 30 });
    expect(march.every((d) => !d.working && d.slots.length === 0)).toBe(true);
  });

  it('врачу и ассистенту подбор закрыт', async () => {
    as('doctor');
    await expect(api.freeDays({ ...FEB, durationMin: 30 })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});

it('специализация подбирается по услуге, у консультаций — по врачу', async () => {
  const { services } = await api.directory();
  const of = (id: string) => specialtyFor(services.find((x) => x.id === id)!);
  expect(['k-01', 'k-02', 'k-03', 'k-14', 'k-20', 'k-10', 'k-07'].map(of)).toEqual(['терапевт', 'хирург', 'ортопед', 'хирург', 'ортопед', 'терапевт', '']);
});
