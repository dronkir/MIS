import { expect, it } from 'vitest';
import { doctorKpi, type KpiVisit } from './doctorKpi';

const visit = (patientId: string, doctorId: string, day: number, p: Partial<KpiVisit> = {}): KpiVisit => ({
  id: `${patientId}-${day}`,
  patientId,
  doctorId,
  specialty: { t1: 'терапевт', t2: 'терапевт', h: 'хирург' }[doctorId]!,
  start: `2027-01-${String(day).padStart(2, '0')}T09:00:00+03:00`,
  first: false,
  amountKop: 100_000,
  planMin: 60,
  ...p,
});
const first = { first: true, amountKop: 0 };

it('конверсия: только к себе и только в платный приём', () => {
  const k = doctorKpi('t1', [
    visit('a', 't1', 1, first), visit('a', 't1', 5),
    visit('b', 't1', 1, first), visit('b', 't1', 5, { amountKop: 0 }),
    visit('c', 't1', 1, first), visit('c', 't2', 5),
    visit('d', 't1', 1, first),
    visit('e', 't2', 1, first), visit('e', 't1', 5),
  ], 0);
  expect(k.primary.length).toBe(4);
  expect(k.values.conversion).toBe(0.25);
});

it('перенаправление: другая специализация, даже после возврата к себе', () => {
  const k = doctorKpi('t1', [
    visit('a', 't1', 1, first), visit('a', 't1', 3), visit('a', 'h', 5),
    visit('b', 't1', 1, first), visit('b', 't2', 5),
  ], 0);
  expect(k.values.redirect).toBe(0.5);
  expect(k.primary[0].redirected?.doctorId).toBe('h');
});

it('тайминг: 120 % — дольше нормы, приём без отметки не считается', () => {
  const k = doctorKpi('t1', [visit('a', 't1', 1, { factMin: 72 }), visit('b', 't1', 2)], 0);
  expect(k.pace).toBe(1.2);
  expect(k.values.timing).toBe(0);
  const fast = doctorKpi('t1', [visit('a', 't1', 1, { factMin: 30 }), visit('b', 't1', 2, { factMin: 66 })], 0);
  expect(fast.pace).toBe(0.8);
  expect(fast.values.timing).toBe(0.5);
});

it('средний чек без бесплатных приёмов, сумма в час по часам смен', () => {
  const k = doctorKpi('t1', [visit('a', 't1', 1, first), visit('a', 't1', 5, { amountKop: 600_000 })], 180);
  expect(k.values).toMatchObject({ check: 600_000, hour: 200_000 });
  expect(doctorKpi('t2', [], 0).values).toEqual({ conversion: null, redirect: null, timing: null, check: null, hour: null });
});
