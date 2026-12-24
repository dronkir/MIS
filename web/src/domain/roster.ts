/**
 * График работы и табель (ГРФ, РАС-02). Месяц живёт в двух состояниях: черновик графика и утверждённый табель.
 * При утверждении план замораживается, дальше меняется только табель, и каждое изменение имеет причину.
 */
import type { Position } from './staff';
import { addDays, minutesToHhmm, monthEnd, weekStart } from './time';
import type { Iso } from './types';

/** Интервал работы в минутах от полуночи. Обед — это разрыв между двумя интервалами: он не оплачивается. */
export interface WorkShift {
  from: number;
  to: number;
  roomId?: string;
}

export const ABSENCES = {
  vacation: { code: 'ОТ', label: 'Отпуск' },
  sick: { code: 'Б', label: 'Больничный' },
  unpaid: { code: 'ДО', label: 'Отпуск без оплаты' },
  no_show: { code: 'НН', label: 'Неявка, причина неизвестна' },
} as const;
export type AbsenceKind = keyof typeof ABSENCES;

/** Работа, которую вводит управляющая. Должность на день смены дописывает сервер. */
export type RosterCellInput = { kind: 'work'; shifts: WorkShift[] } | { kind: AbsenceKind };
export type RosterCell = { kind: 'work'; shifts: WorkShift[]; position: Position } | { kind: AbsenceKind };
/** Дни месяца, где есть смена или отсутствие. Нет даты — выходной. */
export type RosterDays = Record<string, RosterCell>;

export interface RosterPeriod {
  /** YYYY-MM */
  month: string;
  status: 'draft' | 'approved';
  approvedAt?: Iso;
  approvedBy?: string;
  /** Растёт с каждым изменением: утвердить можно только то, что видно на экране. */
  version: number;
}

export interface RosterCorrection {
  id: string;
  employeeId: string;
  date: string;
  /** null — выходной. */
  before: RosterCell | null;
  after: RosterCell | null;
  reason: string;
  comment?: string;
  at: Iso;
  who: string;
}

export interface RosterRow {
  employeeId: string;
  name: string;
  position: Position;
  positionText: string;
  dismissedAt?: string;
  /** Утверждённый план. В черновике пуст. */
  plan: RosterDays;
  /** Черновик графика, а после утверждения — табель. */
  days: RosterDays;
}

/** Пишет система при увольнении; вручную эту причину не выбирают. */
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

export const SHIFT_TEMPLATES: { label: string; shifts: WorkShift[] }[] = [
  { label: 'Утро 9–15', shifts: [{ from: 540, to: 900 }] },
  { label: 'Вечер 16–22', shifts: [{ from: 960, to: 1320 }] },
  { label: 'Обе смены', shifts: [{ from: 540, to: 900 }, { from: 960, to: 1320 }] },
];

/** Часы работы клиники: врач принимает только в них. */
export const CLINIC_OPEN = 540;
export const CLINIC_CLOSE = 1320;
/** Норма врача-стоматолога на ставку: постановление Правительства РФ № 101 от 14.02.2003, приложение 2. */
export const DOCTOR_WEEK_MIN = 33 * 60;

export const cellMinutes = (c: RosterCellInput | null | undefined) => (c?.kind === 'work' ? c.shifts.reduce((n, s) => n + s.to - s.from, 0) : 0);

/** Табель считает часы, поэтому 6 ч 30 мин пишем как «6,5». */
export const hoursText = (min: number) => String(Math.round((min / 60) * 100) / 100).replace('.', ',').replace('-', '−');

const shortTime = (min: number) => (min % 60 === 0 ? String(min / 60) : minutesToHhmm(min));
export const shiftText = (s: WorkShift) => `${shortTime(s.from)}–${shortTime(s.to)}`;

export function cellText(c: RosterCellInput | null | undefined, roomName: (id: string) => string): string {
  if (!c) return 'Выходной';
  if (c.kind !== 'work') return ABSENCES[c.kind].label;
  return c.shifts.map((s) => shiftText(s) + (s.roomId ? `, ${roomName(s.roomId)}` : '')).join('; ');
}

/** Порядок ключей не важен, пустой кабинет равен отсутствию кабинета. */
export function sameCell(a: RosterCellInput | null | undefined, b: RosterCellInput | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  if (a.kind !== 'work' || b.kind !== 'work') return a.kind === b.kind;
  return a.shifts.length === b.shifts.length && a.shifts.every((s, i) => s.from === b.shifts[i].from && s.to === b.shifts[i].to && (s.roomId || '') === (b.shifts[i].roomId || ''));
}

/** Должность сменилась после того, как смену поставили: утвердить такой график нельзя, смену ставят заново. */
export const outdatedPosition = (c: RosterCell | null | undefined, position: Position) => c?.kind === 'work' && c.position !== position;

export function monthDates(month: string): string[] {
  const out: string[] = [];
  const last = monthEnd(`${month}-01`);
  for (let d = `${month}-01`; d <= last; d = addDays(d, 1)) out.push(d);
  return out;
}

export function shiftMonth(month: string, step: number): string {
  const [y, m] = month.split('-').map(Number);
  const n = y * 12 + m - 1 + step;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
}

/** Даты для заполнения «N рабочих через M выходных», начиная с первой даты. */
export function cycleDates(from: string, to: string, on: number, off: number): string[] {
  const out: string[] = [];
  let i = 0;
  for (let d = from; d <= to; d = addDays(d, 1), i++) if (i % (on + off) < on) out.push(d);
  return out;
}

export interface RosterTotals {
  planMin: number;
  factMin: number;
  /** Часы за дни до сегодняшнего: остальное в табеле ещё план. */
  workedMin: number;
  workDays: number;
  absences: Record<AbsenceKind, number>;
}

export function rosterTotals(row: Pick<RosterRow, 'plan' | 'days'>, today: string): RosterTotals {
  const sum = (days: RosterDays, until?: string) => Object.entries(days).reduce((n, [d, c]) => n + (!until || d < until ? cellMinutes(c) : 0), 0);
  const cells = Object.values(row.days);
  const count = (k: AbsenceKind) => cells.filter((c) => c.kind === k).length;
  return {
    planMin: sum(row.plan),
    factMin: sum(row.days),
    workedMin: sum(row.days, today),
    workDays: cells.filter((c) => c.kind === 'work').length,
    absences: { vacation: count('vacation'), sick: count('sick'), unpaid: count('unpaid'), no_show: count('no_show') },
  };
}

/** Что проверить перед утверждением. Утвердить не мешает: решает управляющая. */
export function rosterWarnings(rows: RosterRow[], month: string, today: string): string[] {
  const out: string[] = [];
  if (shiftMonth(month, -1) + '-01' < today) {
    out.push('До начала месяца меньше месяца. Если работа сменная, с графиком знакомят не позднее чем за месяц (ст. 103 ТК РФ).');
  }
  const working = rows.filter((r) => !r.dismissedAt);
  const empty = working.filter((r) => Object.keys(r.days).length === 0);
  if (empty.length > 0) out.push(`Нет ни одной смены: ${empty.map((r) => r.name).join(', ')}.`);

  for (const r of working.filter((x) => x.position === 'doctor')) {
    const weeks = new Map<string, number>();
    for (const [d, c] of Object.entries(r.days)) weeks.set(weekStart(d), (weeks.get(weekStart(d)) ?? 0) + cellMinutes(c));
    const max = Math.max(0, ...weeks.values());
    if (max > DOCTOR_WEEK_MIN) out.push(`${r.name}: до ${hoursText(max)} ч в неделю при норме стоматолога ${DOCTOR_WEEK_MIN / 60} ч на ставку.`);
  }

  const workOf = (position: Position) =>
    rows.flatMap((r) => Object.entries(r.days).flatMap(([date, c]) => (c.kind === 'work' && c.position === position ? c.shifts.map((s) => ({ date, ...s })) : [])));
  const assistants = workOf('assistant');
  const alone = workOf('doctor').filter((d) => !assistants.some((a) => a.date === d.date && a.roomId === d.roomId && a.from <= d.from && a.to >= d.to));
  if (alone.length > 0) out.push(`Смен врачей без ассистента в кабинете: ${alone.length}.`);
  return out;
}
