/**
 * Демо-график. Январь и февраль утверждены, март — черновик, заполненный наполовину.
 * Ассистентов двое на четыре смены в день: на этом примере видно предупреждение о сменах без ассистента.
 */
import type { RosterCell, RosterCorrection, RosterDays, RosterPeriod, WorkShift } from '../../domain/roster';
import type { Position } from '../../domain/staff';
import { addDays, clinicIso, clinicParts, weekdayMon0 } from '../../domain/time';
import { buildShifts } from './fixtures';

export interface RosterMonth extends RosterPeriod {
  /** employeeId → дни. */
  plan: Record<string, RosterDays>;
  days: Record<string, RosterDays>;
  corrections: RosterCorrection[];
}

const work = (position: Position, ...shifts: WorkShift[]): RosterCell => ({ kind: 'work', position, shifts });
const shift = (from: number, to: number, roomId?: string): WorkShift => ({ from: from * 60, to: to * 60, ...(roomId && { roomId }) });

/** Кто в каком кабинете и в какую смену: берём из buildShifts, чтобы график совпадал с историей визитов. */
const doctorShifts = buildShifts()
  .shifts.slice(0, 4)
  .map((s) => ({ doctorId: s.doctorId, shift: { from: clinicParts(s.start).minuteOfDay, to: clinicParts(s.end).minuteOfDay, roomId: s.roomId } }));

function fill(from: string, to: string): Record<string, RosterDays> {
  const out: Record<string, RosterDays> = {};
  const put = (id: string, date: string, cell: RosterCell) => ((out[id] ??= {})[date] = cell);
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const wd = weekdayMon0(d);
    if (wd === 6) continue;
    for (const s of doctorShifts) put(s.doctorId, d, work('doctor', s.shift));
    put('e-belkina', d, work('assistant', shift(9, 15, 'r1')));
    put('e-sorokin', d, work('assistant', shift(16, 22, 'r1')));
    put('e-ivanova', d, work('admin', shift(9, 15)));
    if (wd < 5) put('e-melnikova', d, work('operator', shift(9, 14), shift(15, 18)));
    put('e-lapina', d, work('other', shift(9, 15)));
    if (wd < 5) put('e-gromova', d, work('manager', shift(10, 14), shift(15, 19)));
  }
  return out;
}

const approved = (month: string, days: Record<string, RosterDays>, approvedAt: string): RosterMonth => ({
  month,
  status: 'approved',
  approvedAt,
  approvedBy: 'Управляющий',
  version: 1,
  plan: structuredClone(days),
  days,
  corrections: [],
});

function correct(m: RosterMonth, employeeId: string, date: string, after: RosterCell, reason: string, comment?: string) {
  const days = m.days[employeeId];
  m.corrections.unshift({
    id: `rc-${m.corrections.length + 1}`,
    employeeId,
    date,
    before: days[date] ?? null,
    after,
    reason,
    comment,
    at: clinicIso(date, 9 * 60 + 20),
    who: 'Управляющий',
  });
  days[date] = after;
}

export function rosterMonths(): RosterMonth[] {
  // Демо-история визитов начинается 18 января.
  const jan = fill('2027-01-18', '2027-01-31');
  jan['e-rybakov'] = Object.fromEntries(
    Object.keys(jan['e-ivanova'])
      .filter((d) => d <= '2027-01-29')
      .map((d) => [d, work('admin', shift(16, 22))]),
  );
  const january = approved('2027-01', jan, clinicIso('2026-12-16', 12 * 60));
  const february = approved('2027-02', fill('2027-02-01', '2027-02-28'), clinicIso('2026-12-30', 12 * 60));
  correct(february, 'e-ivanova', '2027-02-03', work('admin', shift(9, 13)), 'Опоздание или ранний уход', 'Ушла в 13:00, отпросилась');
  correct(february, 'e-sorokin', '2027-02-04', { kind: 'sick' }, 'Болезнь');
  correct(february, 'e-belkina', '2027-02-04', work('assistant', shift(9, 15, 'r1'), shift(16, 22, 'r1')), 'Замена коллеги', 'Вышла за Сорокина');
  correct(february, 'e-sorokin', '2027-02-05', { kind: 'sick' }, 'Болезнь');

  const mar = fill('2027-03-01', '2027-03-13');
  for (let d = '2027-03-09'; d <= '2027-03-14'; d = addDays(d, 1)) mar['e-belkina'][d] = { kind: 'vacation' };
  return [january, february, { month: '2027-03', status: 'draft', version: 1, plan: {}, days: mar, corrections: [] }];
}
