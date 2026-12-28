import { expect, it } from 'vitest';
import { buildBoard as webBoard } from '../../web/src/domain/board';
import { addMinutes, clinicIso } from '../../web/src/domain/time';
import type { Appointment, Employee } from '../../web/src/domain/types';
import { type BoardSourceVisit, buildBoard } from '../src/modules/board/board';

/** Псевдослучайные дни: одинаковый набор при каждом запуске. */
function random(seed: number) {
  let x = seed;
  return (n: number) => {
    x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((x / 2_147_483_648) * n);
  };
}
const STATUSES = ['booked', 'confirmed', 'arrived', 'arrived', 'in_chair', 'completed', 'no_show', 'cancelled'] as const;

it('табло на сервере и в демо одинаковое', () => {
  const date = '2027-02-24';
  const rooms = [{ id: 'r1', name: 'Кабинет 1' }, { id: 'r2', name: 'Кабинет 2' }];
  const doctors = ['d1', 'd2', 'd3'].map((id) => ({ id, fullName: `Врач ${id}`, specialty: 'терапевт' })) as Employee[];
  const seen = new Set<string>();
  let delays = 0;
  for (let seed = 1; seed <= 500; seed++) {
    const r = random(seed);
    const now = clinicIso(date, 480 + r(840));
    const shifts = [
      { doctorId: 'd1', roomId: 'r1', start: clinicIso(date, 540), end: clinicIso(date, 900) },
      { doctorId: 'd2', roomId: 'r1', start: clinicIso(date, 960), end: clinicIso(date, 1320) },
      { doctorId: 'd3', roomId: 'r2', start: clinicIso(date, 540 + 60 * r(4)), end: clinicIso(date, 1200) },
    ];
    const visits = Array.from({ length: r(10) }, (_, i) => {
      const start = clinicIso(date, 540 + 5 * r(144));
      const status = STATUSES[r(STATUSES.length)]!;
      return {
        id: `a${i}`,
        doctorId: `d${1 + r(3)}`,
        roomId: `r${1 + r(2)}`,
        start,
        end: addMinutes(start, 15 * (1 + r(6))),
        status,
        startedAt: status === 'in_chair' ? addMinutes(now, -r(90)) : undefined,
        called: status === 'arrived' && r(3) === 0 ? { at: now, seq: 1 + i } : undefined,
      } as Appointment;
    });

    const ms = (iso?: string) => (iso === undefined ? undefined : Date.parse(iso));
    const span = <T extends { start: string; end: string }>(x: T) => ({ ...x, start: Date.parse(x.start), end: Date.parse(x.end) });
    const expected = webBoard({ now, rooms, doctors, appointments: visits, shifts });
    const actual = buildBoard(
      Date.parse(now),
      rooms,
      new Map(doctors.map((d) => [d.id, { fullName: d.fullName, specialty: d.specialty }])),
      visits.map((v): BoardSourceVisit => ({ ...span(v), startedAt: ms(v.startedAt), calledSeq: v.called?.seq })),
      shifts.map(span),
    );
    expect(actual, `день ${seed}`).toEqual(
      expected.rooms.map((room) => ({
        ...room,
        now: { ...room.now, ...('start' in room.now && { start: ms(room.now.start) }), ...('at' in room.now && { at: ms(room.now.at) }) },
        next: room.next.map((v) => ({ ...v, start: ms(v.start), delayedTo: ms(v.delayedTo) })),
      })),
    );
    for (const room of actual) {
      seen.add(room.now.kind);
      delays += room.next.filter((v) => v.delayedTo).length;
    }
  }
  expect([...seen].sort()).toEqual(['closed', 'in_progress', 'invite', 'opens', 'waiting']);
  expect(delays).toBeGreaterThan(50);
});
