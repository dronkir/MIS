import { expect, it } from 'vitest';
import * as web from '../../web/src/domain/cabinet';
import { addMinutes, clinicIso } from '../../web/src/domain/time';
import type { Appointment } from '../../web/src/domain/types';
import * as api from '../src/modules/cabinet/cabinet.rules';

const DATE = '2027-02-24';
const NOW = clinicIso(DATE, 600);

it('сроки и пределы на сервере и в демо одинаковые', () => {
  for (const k of ['BOOK_LEAD_MIN', 'MOVE_LEAD_MIN', 'CONFIRM_WINDOW_MIN', 'HORIZON_DAYS', 'MAX_UPCOMING', 'COMPLAINT_MAX'] as const) expect(api[k], k).toBe(web[k]);
});

it('что пациент видит о визите и может с ним сделать, совпадает', () => {
  const statuses = ['booked', 'confirmed', 'arrived', 'in_chair', 'completed', 'no_show', 'cancelled'] as const;
  for (const status of statuses) {
    for (const left of [-90, -30, 0, 60, 239, 240, 1440, 1445, 5000]) {
      for (const asked of [false, true]) {
        const start = addMinutes(NOW, left);
        const end = addMinutes(start, 60);
        const demo = web.toCabinetVisit({ id: 'a', status, start, end, title: 'Осмотр', doctorId: 'd', version: 1, cancelRequestedAt: asked ? NOW : undefined } as Appointment, NOW);
        const server = api.visitView({ id: 'a', patientId: 'p', status, start: new Date(start), end: new Date(end), title: 'Осмотр', doctorId: 'd', version: 1, planId: null, cancelRequested: asked }, Date.parse(NOW));
        expect(server, `${status} ${left} ${asked}`).toEqual({ ...demo, start: new Date(start).toISOString(), end: new Date(end).toISOString() });
      }
    }
  }
});

it('предлагаемое время совпадает', () => {
  const slots = [570, 660, 720, 735, 750, 765, 900].flatMap((m) => [{ start: clinicIso(DATE, m), doctorId: 'd1', roomId: 'r1' }]).concat([735, 765].map((m) => ({ start: clinicIso(DATE, m), doctorId: 'd2', roomId: 'r2' })));
  const demo = web.offeredSlots({ date: DATE, working: true, capacity: 1, slots }, NOW).slots;
  const server = api.offeredSlots({ slots }, Date.parse(NOW)).map(({ start, doctorId }) => ({ start, doctorId }));
  expect(server).toEqual(demo);
  expect(server.length).toBeGreaterThan(2);
});
