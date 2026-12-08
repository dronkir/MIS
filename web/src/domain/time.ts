import type { Iso } from './types';

/** Часовой пояс клиники. Россия без перехода на летнее время, смещение постоянное. */
export const CLINIC_TZ = 'Europe/Moscow';
export const CLINIC_OFFSET = '+03:00';

const partsFmt = new Intl.DateTimeFormat('ru-RU', {
  timeZone: CLINIC_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export interface ClinicParts {
  date: string; // YYYY-MM-DD
  hh: number;
  mm: number;
  minuteOfDay: number;
}

export function clinicParts(iso: Iso): ClinicParts {
  const p = Object.fromEntries(partsFmt.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  const hh = Number(p.hour);
  const mm = Number(p.minute);
  return { date: `${p.year}-${p.month}-${p.day}`, hh, mm, minuteOfDay: hh * 60 + mm };
}

/** Дата клиники + минуты от полуночи → ISO со смещением клиники. */
export function clinicIso(date: string, minuteOfDay: number): Iso {
  const hh = String(Math.floor(minuteOfDay / 60)).padStart(2, '0');
  const mm = String(minuteOfDay % 60).padStart(2, '0');
  return `${date}T${hh}:${mm}:00${CLINIC_OFFSET}`;
}

export function hhmm(iso: Iso): string {
  const { hh, mm } = clinicParts(iso);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function minutesToHhmm(min: number): string {
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
}

/** 315 → «5 ч 15 мин» */
export function formatDuration(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return [h ? `${h} ч` : '', m || !h ? `${m} мин` : ''].filter(Boolean).join(' ');
}

export function durationMin(start: Iso, end: Iso): number {
  return Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60_000);
}

export function addMinutes(iso: Iso, min: number): Iso {
  const shifted = new Date(new Date(iso).getTime() + min * 60_000).toISOString();
  const { date, minuteOfDay } = clinicParts(shifted);
  return clinicIso(date, minuteOfDay);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00${CLINIC_OFFSET}`);
  d.setUTCDate(d.getUTCDate() + days);
  return clinicParts(d.toISOString()).date;
}

const dayFmt = new Intl.DateTimeFormat('ru-RU', { timeZone: CLINIC_TZ, weekday: 'short', day: 'numeric', month: 'long' });
const dateFmt = new Intl.DateTimeFormat('ru-RU', { timeZone: CLINIC_TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
const dmFmt = new Intl.DateTimeFormat('ru-RU', { timeZone: CLINIC_TZ, day: 'numeric', month: 'long' });

/** «Пн, 8 февраля» */
export function formatDay(date: string): string {
  const s = dayFmt.format(new Date(`${date}T12:00:00${CLINIC_OFFSET}`));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** «08.02.2027» */
export function formatDate(isoOrDate: string): string {
  const iso = isoOrDate.length === 10 ? `${isoOrDate}T12:00:00${CLINIC_OFFSET}` : isoOrDate;
  return dateFmt.format(new Date(iso));
}

/** «8 февраля» */
export function formatDayMonth(isoOrDate: string): string {
  const iso = isoOrDate.length === 10 ? `${isoOrDate}T12:00:00${CLINIC_OFFSET}` : isoOrDate;
  return dmFmt.format(new Date(iso));
}

export function ageOn(birthDate: string, onDate: string): number {
  const [by, bm, bd] = birthDate.split('-').map(Number);
  const [y, m, d] = onDate.split('-').map(Number);
  let age = y - by;
  if (m < bm || (m === bm && d < bd)) age -= 1;
  return age;
}

/** «ДД.ММ.ГГГГ» → «ГГГГ-ММ-ДД»; null, если дата некорректна. */
export function parseRuDate(input: string): string | null {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(input.trim());
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  const date = new Date(`${yyyy}-${mm}-${dd}T12:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.getUTCDate() !== Number(dd) || date.getUTCMonth() + 1 !== Number(mm)) return null;
  return `${yyyy}-${mm}-${dd}`;
}

export function overlaps(aStart: Iso, aEnd: Iso, bStart: Iso, bEnd: Iso): boolean {
  return new Date(aStart) < new Date(bEnd) && new Date(bStart) < new Date(aEnd);
}

/** День недели 0 = понедельник … 6 = воскресенье. */
export function weekdayMon0(date: string): number {
  return (new Date(`${date}T12:00:00${CLINIC_OFFSET}`).getUTCDay() + 6) % 7;
}

/** Понедельник недели, в которую попадает дата. */
export function weekStart(date: string): string {
  return addDays(date, -weekdayMon0(date));
}

export function monthStart(date: string): string {
  return `${date.slice(0, 8)}01`;
}

export function monthEnd(date: string): string {
  const next = addDays(`${date.slice(0, 8)}28`, 4);
  return addDays(monthStart(next), -1);
}

const monthFmt = new Intl.DateTimeFormat('ru-RU', { timeZone: CLINIC_TZ, month: 'long', year: 'numeric' });
/** «Февраль 2027 г.» */
export function formatMonth(date: string): string {
  const s = monthFmt.format(new Date(`${date}T12:00:00${CLINIC_OFFSET}`));
  return s.charAt(0).toUpperCase() + s.slice(1);
}
