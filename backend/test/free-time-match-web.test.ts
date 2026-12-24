import { expect, it } from 'vitest';
import * as web from '../../web/src/domain/schedule';
import { addMinutes, clinicIso } from '../../web/src/domain/time';
import type { Appointment } from '../../web/src/domain/types';
import { freeDay } from '../src/modules/schedule/free-time';

/** Псевдослучайные дни: одинаковый набор при каждом запуске. */
function random(seed: number) {
  let x = seed;
  return (n: number) => {
    x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((x / 2_147_483_648) * n);
  };
}

it('свободное время на сервере и в демо одинаковое', () => {
  const date = '2027-02-24';
  let offered = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const r = random(seed);
    const shifts = [
      { doctorId: 'd1', roomId: 'r1', start: clinicIso(date, 540), end: clinicIso(date, 900 + 60 * r(3)) },
      { doctorId: r(2) ? 'd2' : 'd1', roomId: 'r2', start: clinicIso(date, 960), end: clinicIso(date, 1320) },
      { doctorId: 'd3', roomId: 'r2', start: clinicIso(date, 540), end: clinicIso(date, 960) },
    ];
    const blocks = ['r1', 'r2'].map((roomId) => ({ roomId, start: clinicIso(date, 900), end: clinicIso(date, 960), reason: 'Перерыв' }));
    const visits = Array.from({ length: r(8) }, (_, i) => {
      const start = clinicIso(date, 540 + 5 * r(144));
      return { id: `a${i}`, doctorId: `d${1 + r(3)}`, roomId: `r${1 + r(2)}`, start, end: addMinutes(start, 15 * (1 + r(6))), status: (['booked', 'confirmed', 'cancelled', 'no_show'] as const)[r(4)] } as Appointment;
    });
    const now = clinicIso(date, 420 + r(600));
    const durationMin = 15 * (1 + r(8));
    const moving = r(2) ? visits[0] : undefined;

    const ms = <T extends { start: string; end: string }>(x: T) => ({ ...x, start: Date.parse(x.start), end: Date.parse(x.end) });
    const expected = web.freeDay(date, durationMin, now, visits, shifts, blocks, moving);
    const busy = visits.filter((v) => !['cancelled', 'no_show'].includes(v.status!) && v !== moving).map(ms);
    const actual = freeDay(date, durationMin, Date.parse(now), busy, shifts.map(ms), blocks.map(ms), moving && { roomId: moving.roomId, start: Date.parse(moving.start) });
    expect(actual, `день ${seed}`).toEqual({ ...expected, slots: expected.slots.map((x) => ({ ...x, start: new Date(x.start).toISOString() })) });
    offered += actual.slots.length;
  }
  expect(offered).toBeGreaterThan(1000);
});
