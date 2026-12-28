import { describe, expect, it } from 'vitest';
import { buildBoard } from './board';
import { clinicIso } from './time';
import type { Appointment, AppointmentStatus, Employee } from './types';

const t = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return clinicIso('2027-02-08', h! * 60 + m!);
};
const doctors: Employee[] = [
  { id: 'd1', fullName: 'Орлова Татьяна Алексеевна', shortName: 'Орлова Т. А.', specialty: 'терапевт' },
  { id: 'd2', fullName: 'Белов Сергей Игоревич', shortName: 'Белов С. И.', specialty: 'ортопед' },
];
const shifts = [
  { doctorId: 'd1', roomId: 'r1', start: t('09:00'), end: t('15:00') },
  { doctorId: 'd2', roomId: 'r1', start: t('16:00'), end: t('22:00') },
];
const visit = (from: string, to: string, status: AppointmentStatus, extra: Partial<Appointment> = {}): Appointment => ({
  id: `a-${from}`,
  patientId: 'p-secret',
  doctorId: 'd1',
  roomId: 'r1',
  start: t(from),
  end: t(to),
  status,
  title: 'Удаление 38',
  serviceIds: ['s-extract'],
  firstVisit: false,
  version: 1,
  ...extra,
});
const room = (now: string, appointments: Appointment[]) => buildBoard({ now: t(now), rooms: [{ id: 'r1', name: 'Кабинет 1' }], doctors, appointments, shifts }).rooms[0]!;
const called = { at: t('11:58'), seq: 2 };

describe('Табло: что происходит в кабинете', () => {
  it('приглашённый пациент показан по времени записи и не повторяется в очереди', () => {
    const r = room('11:58', [visit('12:00', '12:30', 'arrived', { called }), visit('12:30', '13:00', 'arrived')]);
    expect(r.now).toEqual({ kind: 'invite', start: t('12:00'), seq: 2 });
    expect(r.next.map((v) => v.start)).toEqual([t('12:30')]);
  });

  it('перерыв, конец дня и врач следующей смены', () => {
    expect(room('15:30', []).now).toEqual({ kind: 'opens', at: t('16:00') });
    expect(room('15:30', []).doctor?.specialty).toBe('ортопед');
    expect(room('22:10', []).now).toEqual({ kind: 'closed' });
  });

  it('смена кончилась, а пациент ещё ждёт: приём не объявляется оконченным', () => {
    expect(room('22:10', [visit('21:30', '22:00', 'arrived', { doctorId: 'd2' })]).now).toEqual({ kind: 'waiting' });
  });
});

describe('Табло: очередь', () => {
  it('без отменённых, завершённых и тех, чьё время вышло', () => {
    const r = room('12:10', [
      visit('09:00', '09:30', 'completed'),
      visit('10:00', '10:30', 'booked'),
      visit('11:00', '11:30', 'cancelled'),
      visit('11:30', '12:00', 'no_show'),
      visit('12:30', '13:00', 'confirmed'),
    ]);
    expect(r.next.map((v) => v.start)).toEqual([t('12:30')]);
  });

  it('у визита к другому врачу указан врач', () => {
    const r = room('14:00', [visit('14:30', '15:00', 'booked'), visit('16:00', '17:00', 'booked', { doctorId: 'd2' })]);
    expect(r.next.map((v) => v.doctor?.specialty)).toEqual([undefined, 'ортопед']);
  });

  it('задержка считается от фактического начала и гасится окном в расписании', () => {
    const r = room('12:25', [
      visit('12:00', '12:30', 'in_chair', { startedAt: t('12:20') }),
      visit('12:30', '13:00', 'arrived'),
      visit('13:00', '13:30', 'booked'),
      visit('14:00', '14:30', 'booked'),
    ]);
    expect(r.now.kind).toBe('in_progress');
    expect(r.next.map((v) => v.delayedTo)).toEqual([t('12:50'), t('13:20'), undefined]);
  });

  it('опоздавший, который не отметился, следующих не задерживает', () => {
    const r = room('12:15', [visit('12:00', '13:00', 'booked'), visit('13:00', '13:30', 'arrived')]);
    expect(r.next.map((v) => v.delayedTo)).toEqual([undefined, undefined]);
  });
});
