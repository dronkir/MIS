import type { Position } from '../staff/staff.dto';

/** Правила ячейки графика. Совпадают с web/src/domain/roster.ts, списки сверяет test/roster-match-web.test.ts. */
export const ABSENCE_KINDS = ['vacation', 'sick', 'unpaid', 'no_show'] as const;
export type AbsenceKind = (typeof ABSENCE_KINDS)[number];
export const CELL_KINDS = ['work', ...ABSENCE_KINDS] as const;

export const DISMISS_REASON = 'Увольнение';
export const OTHER_REASON = 'Другое';
export const CORRECTION_REASONS = [
  'Болезнь',
  'Отпуск или отгул',
  'Замена коллеги',
  'Дополнительная работа',
  'Опоздание или ранний уход',
  'Неявка',
  'Новый сотрудник',
  'Изменение графика клиники',
  'Ошибка в графике',
  OTHER_REASON,
];

/** Минуты от полуночи по времени клиники. */
export interface WorkShift {
  from: number;
  to: number;
  roomId?: string;
}
export type RosterCell = { kind: 'work'; shifts: WorkShift[]; position: Position } | { kind: AbsenceKind };
/** Дата → ячейка. Нет даты — выходной. */
export type RosterDays = Record<string, RosterCell>;

export interface EntryValues {
  kind: string;
  position: string | null;
  from_min: number | null;
  to_min: number | null;
  room_id: string | null;
}

export function toEntries(cell: RosterCell | null): EntryValues[] {
  if (!cell) return [];
  if (cell.kind !== 'work') return [{ kind: cell.kind, position: null, from_min: null, to_min: null, room_id: null }];
  return cell.shifts.map((s) => ({ kind: 'work', position: cell.position, from_min: s.from, to_min: s.to, room_id: s.roomId ?? null }));
}

/** Собирает дни из строк БД. Строки идут по времени начала. */
export function toDays(entries: (EntryValues & { date: string })[]): RosterDays {
  const days: RosterDays = {};
  for (const e of entries) {
    if (e.kind !== 'work') {
      days[e.date] = { kind: e.kind as AbsenceKind };
      continue;
    }
    const shift: WorkShift = { from: e.from_min!, to: e.to_min!, ...(e.room_id && { roomId: e.room_id }) };
    const cell = days[e.date];
    if (cell?.kind === 'work') cell.shifts.push(shift);
    else days[e.date] = { kind: 'work', position: e.position as Position, shifts: [shift] };
  }
  return days;
}

/** Должность тоже сравнивается: после её смены те же часы нужно поставить заново. */
export const sameCell = (a: RosterCell | null, b: RosterCell | null) => JSON.stringify(toEntries(a)) === JSON.stringify(toEntries(b));

const hhmm = (min: number) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
const shortTime = (min: number) => (min % 60 === 0 ? String(min / 60) : hhmm(min));
export const timeText = hhmm;
export const shiftText = (s: { from: number; to: number }) => `${shortTime(s.from)}–${shortTime(s.to)}`;
export const dateText = (d: string) => d.split('-').reverse().join('.');
