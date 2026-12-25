import { describe, expect, it } from 'vitest';
import { checkSlot, nextFreeSlots } from './schedule';
import { clinicIso, monthEnd, monthStart, weekdayMon0, weekStart } from './time';
import type { Appointment, RoomBlock, Shift } from './types';

const D = '2027-02-08';
const t = (h: number, m = 0) => clinicIso(D, h * 60 + m);
const shifts: Shift[] = [
  { doctorId: 'doc', roomId: 'r1', start: t(9), end: t(15) },
  { doctorId: 'doc2', roomId: 'r2', start: t(9), end: t(15) },
];
const blocks: RoomBlock[] = [{ roomId: 'r1', start: t(13), end: t(13, 30), reason: 'Технический перерыв' }];
const appt = (id: string, roomId: string, doctorId: string, s: string, e: string, status: Appointment['status'] = 'booked'): Appointment => ({
  id, patientId: 'p', doctorId, roomId, start: s, end: e, status, title: '', serviceIds: [], firstVisit: false, version: 1,
});
const appts = [appt('a1', 'r1', 'doc', t(10), t(11)), appt('a2', 'r1', 'doc', t(11), t(11, 30), 'cancelled')];

describe('checkSlot (РАС-04)', () => {
  it('свободный слот в смене проходит', () => {
    expect(checkSlot({ roomId: 'r1', start: t(9), durationMin: 60 }, appts, shifts, blocks).problems).toEqual([]);
  });
  it('пересечение с визитом в кабинете', () => {
    const r = checkSlot({ roomId: 'r1', start: t(9, 30), durationMin: 60 }, appts, shifts, blocks);
    expect(r.problems.map((p) => p.code)).toContain('APPOINTMENT_OVERLAP');
  });
  it('отменённый визит слот не держит', () => {
    expect(checkSlot({ roomId: 'r1', start: t(11), durationMin: 30 }, appts, shifts, blocks).problems).toEqual([]);
  });
  it('визит за конец смены запрещён', () => {
    const r = checkSlot({ roomId: 'r1', start: t(14, 30), durationMin: 60 }, appts, shifts, blocks);
    expect(r.problems.map((p) => p.code)).toContain('AFTER_SHIFT_END');
  });
  it('технический перерыв закрыт для записи', () => {
    const r = checkSlot({ roomId: 'r1', start: t(12, 45), durationMin: 30 }, appts, shifts, blocks);
    expect(r.problems.map((p) => p.code)).toContain('ROOM_BLOCKED');
  });
  it('вне смены — NO_SHIFT', () => {
    expect(checkSlot({ roomId: 'r1', start: t(16), durationMin: 30 }, appts, shifts, blocks).problems[0].code).toBe('NO_SHIFT');
  });
  it('перенос не конфликтует сам с собой', () => {
    expect(checkSlot({ roomId: 'r1', start: t(10, 15), durationMin: 30, ignoreAppointmentId: 'a1' }, appts, shifts, blocks).problems).toEqual([]);
  });
});

describe('nextFreeSlots', () => {
  it('предлагает ближайшие окна нужной длины у того же врача', () => {
    const slots = nextFreeSlots('doc', t(9, 30), 60, appts, shifts, blocks);
    expect(slots.map((s) => s.start)).toEqual([t(11), t(12)]);
  });
});

describe('календарь для недели и месяца', () => {
  it('неделя начинается с понедельника', () => {
    expect(weekdayMon0('2027-02-08')).toBe(0);
    expect(weekStart('2027-02-14')).toBe('2027-02-08');
    expect(weekStart('2027-02-08')).toBe('2027-02-08');
  });
  it('границы месяца, включая февраль и високосный год', () => {
    expect(monthStart('2027-02-17')).toBe('2027-02-01');
    expect(monthEnd('2027-02-17')).toBe('2027-02-28');
    expect(monthEnd('2028-02-03')).toBe('2028-02-29');
    expect(monthEnd('2027-12-31')).toBe('2027-12-31');
  });
});
