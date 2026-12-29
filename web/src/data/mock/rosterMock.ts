/**
 * Демо-сервер графика и табеля. Правила проверяются здесь, а не на экране: план после утверждения
 * не меняется, изменение без причины не проходит, два врача не попадают в один кабинет.
 */
import {
  CLINIC_CLOSE,
  CLINIC_OPEN,
  CORRECTION_REASONS,
  DISMISS_REASON,
  monthDates,
  OTHER_REASON,
  outdatedPosition,
  type RosterCell,
  type RosterCellInput,
  type RosterCorrection,
  sameCell,
  shiftText,
  ABSENCES,
} from '../../domain/roster';
import { visitsOutsideShift } from '../../domain/schedule';
import { positionText, shortNameOf, type StaffMember } from '../../domain/staff';
import { clinicIso, clinicParts, formatDate } from '../../domain/time';
import type { Appointment, Permission, RoomBlock, Shift } from '../../domain/types';
import { ApiError, type RosterApi } from '../contract';
import { DEMO_NOW, DEMO_TODAY } from './fixtures';
import { type RosterMonth, rosterMonths } from './rosterFixtures';

interface Ctx {
  require: (p: Permission) => void;
  can: (p: Permission) => boolean;
  audit: (action: string, details: string) => void;
  nextId: (prefix: string) => string;
  delay: <T>(v: T) => Promise<T>;
  who: () => string;
  members: () => StaffMember[];
  roomIds: string[];
  appointments: () => Appointment[];
  patientName: (id: string) => string;
  /** Общие с записью массивы: график обновляет их на месте. */
  shifts: Shift[];
  blocks: RoomBlock[];
  /** Зарплата за месяц утверждена: табель, по которому её посчитали, закрыт. */
  payrollClosed: (month: string) => boolean;
}

const invalid = (message: string) => new ApiError('VALIDATION', message);
const POSITION_ORDER: StaffMember['position'][] = ['doctor', 'assistant', 'admin', 'operator', 'manager', 'other'];
const BREAK = { from: 15 * 60, to: 16 * 60, reason: 'Технический перерыв, запись закрыта' };

export function createRosterMock({ require, can, audit, nextId, delay, who, members, roomIds, appointments, patientName, shifts, blocks, payrollClosed }: Ctx) {
  const months = new Map(rosterMonths().map((m) => [m.month, m]));

  /** Смены врача в дне: по ним открывается запись. */
  const doctorShifts = (doctorId: string, date: string, cell: RosterCell | null | undefined): Shift[] =>
    cell?.kind === 'work' && cell.position === 'doctor'
      ? cell.shifts.map((s) => ({ doctorId, roomId: s.roomId!, start: clinicIso(date, s.from), end: clinicIso(date, s.to) }))
      : [];

  /** Запись открыта только в утверждённых месяцах: черновик меняется свободно, пациентов на него ставить нельзя. */
  const rebuild = () => {
    const next: Shift[] = [];
    for (const m of months.values()) {
      if (m.status !== 'approved') continue;
      for (const [id, days] of Object.entries(m.days)) for (const [date, cell] of Object.entries(days)) next.push(...doctorShifts(id, date, cell));
    }
    next.sort((a, b) => a.start.localeCompare(b.start) || a.roomId.localeCompare(b.roomId));
    shifts.splice(0, shifts.length, ...next);
    const dates = [...new Set(next.map((s) => clinicParts(s.start).date))];
    blocks.splice(
      0,
      blocks.length,
      ...dates.flatMap((d) => roomIds.map((roomId) => ({ roomId, start: clinicIso(d, BREAK.from), end: clinicIso(d, BREAK.to), reason: BREAK.reason }))),
    );
  };
  rebuild();

  const monthOf = (month: string): RosterMonth => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw invalid('Проверьте месяц.');
    return months.get(month) ?? { month, status: 'draft', version: 0, plan: {}, days: {}, corrections: [] };
  };

  const put = (m: RosterMonth, employeeId: string, date: string, cell: RosterCell | null) => {
    const days = (m.days[employeeId] ??= {});
    if (cell) days[date] = cell;
    else delete days[date];
  };

  const cleanCell = (input: RosterCellInput | null, e: StaffMember): RosterCell | null => {
    if (!input) return null;
    if (input.kind !== 'work') {
      if (!(input.kind in ABSENCES)) throw invalid('Выберите вид отсутствия.');
      return { kind: input.kind };
    }
    const list = [...input.shifts].sort((a, b) => a.from - b.from);
    if (list.length < 1 || list.length > 2) throw invalid('В дне может быть один или два интервала работы.');
    const clean = list.map((s, i) => {
      const ok = [s.from, s.to].every((t) => Number.isInteger(t) && t >= 0 && t <= 1440 && t % 15 === 0);
      if (!ok || s.from >= s.to) throw invalid('Проверьте время: начало раньше конца, шаг 15 минут.');
      if (i > 0 && s.from < list[i - 1].to) throw invalid('Интервалы работы пересекаются.');
      if (e.position !== 'doctor' && e.position !== 'assistant') return { from: s.from, to: s.to };
      if (s.roomId && !roomIds.includes(s.roomId)) throw invalid('Кабинет не найден.');
      if (e.position === 'doctor') {
        if (!s.roomId) throw invalid('Укажите кабинет: без него к врачу нельзя записать пациента.');
        if (s.from < CLINIC_OPEN || s.to > CLINIC_CLOSE) throw invalid('Врач принимает в часы работы клиники, с 9:00 до 22:00.');
      }
      return { from: s.from, to: s.to, ...(s.roomId && { roomId: s.roomId }) };
    });
    return { kind: 'work', shifts: clean, position: e.position };
  };

  /** РАС-04: в одном кабинете в одно время один врач. */
  const assertRoomFree = (m: RosterMonth, e: StaffMember, date: string, cell: RosterCell | null) => {
    if (cell?.kind !== 'work' || cell.position !== 'doctor') return;
    for (const [otherId, days] of Object.entries(m.days)) {
      const other = days[date];
      if (otherId === e.id || other?.kind !== 'work' || other.position !== 'doctor') continue;
      const clash = other.shifts.find((o) => cell.shifts.some((s) => s.roomId === o.roomId && s.from < o.to && o.from < s.to));
      if (clash) {
        const name = shortNameOf(members().find((x) => x.id === otherId)!);
        throw new ApiError('ROOM_TAKEN', `${formatDate(date)}: кабинет занят, ${name} работает в нём ${shiftText(clash)}.`);
      }
    }
  };

  const correction = (m: RosterMonth, c: Omit<RosterCorrection, 'id' | 'at' | 'who'>) => m.corrections.unshift({ id: nextId('rc'), at: DEMO_NOW, who: who(), ...c });

  const api: RosterApi = {
    async roster(month) {
      require('roster.edit');
      const m = monthOf(month);
      const rows = members()
        .filter((e) => !e.dismissedAt || Object.keys(m.days[e.id] ?? {}).length > 0 || Object.keys(m.plan[e.id] ?? {}).length > 0)
        .sort((a, b) => POSITION_ORDER.indexOf(a.position) - POSITION_ORDER.indexOf(b.position))
        .map((e) => ({
          employeeId: e.id,
          name: shortNameOf(e),
          position: e.position,
          positionText: positionText(e),
          dismissedAt: e.dismissedAt,
          plan: m.plan[e.id] ?? {},
          days: m.days[e.id] ?? {},
        }));
      const strandedVisits = visitsOutsideShift(appointments(), shifts, DEMO_NOW)
        .filter((a) => clinicParts(a.start).date.startsWith(month))
        .sort((a, b) => a.start.localeCompare(b.start))
        .map((a) => {
          const d = members().find((e) => e.id === a.doctorId);
          return { id: a.id, start: a.start, patientName: patientName(a.patientId), doctorName: d ? shortNameOf(d) : '—' };
        });
      const { status, approvedAt, approvedBy, version, corrections } = m;
      return delay(structuredClone({ period: { month, status, approvedAt, approvedBy, version }, rows, corrections: can('roster.manage') ? corrections : [], strandedVisits }));
    },

    async changeRoster({ month, employeeId, dates, cell, reason, comment, confirmVisits }) {
      require('roster.edit');
      const m = monthOf(month);
      if (m.status === 'approved' && !can('roster.manage')) throw new ApiError('PERMISSION_DENIED', 'Месяц утверждён. Менять табель может только управляющая.');
      if (payrollClosed(month)) throw new ApiError('PAYROLL_CLOSED', 'Зарплата за этот месяц на проверке или утверждена, табель закрыт. Сначала верните расчёт на доработку.');
      const e = members().find((x) => x.id === employeeId);
      if (!e) throw new ApiError('NOT_FOUND', 'Сотрудник не найден.');
      const inMonth = new Set(monthDates(month));
      const unique = [...new Set(dates)].sort();
      if (unique.length === 0) throw invalid('Выберите хотя бы один день.');
      if (unique.some((d) => !inMonth.has(d))) throw invalid('День не относится к этому месяцу.');
      // Уволенному можно исправить отработанное, но не поставить новые смены.
      if (e.dismissedAt && unique.some((d) => d > e.dismissedAt!)) throw new ApiError('DISMISSED', `Сотрудник уволен ${formatDate(e.dismissedAt)}.`);
      if (cell?.kind === 'no_show' && unique.some((d) => d > DEMO_TODAY)) throw invalid('Неявку нельзя поставить на будущий день.');

      const next = cleanCell(cell, e);
      const why = reason?.trim() ?? '';
      const note = comment?.trim() || undefined;
      if (m.status === 'approved') {
        if (!CORRECTION_REASONS.includes(why)) throw new ApiError('REASON_REQUIRED', 'Месяц утверждён. Укажите причину изменения.');
        if (why === OTHER_REASON && !note) throw new ApiError('REASON_REQUIRED', 'Для причины «Другое» напишите, что произошло.');
      }
      const changed = unique.filter((d) => !sameCell(m.days[e.id]?.[d], next) || (next?.kind === 'work' && outdatedPosition(m.days[e.id]?.[d], e.position)));
      if (changed.length === 0) throw new ApiError('NO_CHANGES', 'Ничего не изменилось.');
      for (const d of changed) assertRoomFree(m, e, d, next);

      if (m.status === 'approved' && !confirmVisits) {
        const after = [...shifts.filter((s) => s.doctorId !== e.id || !changed.includes(clinicParts(s.start).date)), ...changed.flatMap((d) => doctorShifts(e.id, d, next))];
        const already = new Set(visitsOutsideShift(appointments(), shifts, DEMO_NOW).map((a) => a.id));
        const visits = visitsOutsideShift(appointments(), after, DEMO_NOW).filter((a) => !already.has(a.id)).length;
        if (visits > 0) throw new ApiError('VISITS_AFFECTED', `Без врача останутся записанные пациенты: ${visits}. Их нужно перенести или отменить в расписании.`, { visits });
      }

      months.set(month, m);
      for (const date of changed) {
        const before = m.days[e.id]?.[date] ?? null;
        put(m, e.id, date, next && structuredClone(next));
        if (m.status === 'approved') correction(m, { employeeId, date, before, after: next, reason: why, comment: note });
      }
      m.version += 1;
      if (m.status === 'approved') rebuild();
      audit(m.status === 'approved' ? 'timesheet.correct' : 'roster.update', `${shortNameOf(e)}: ${changed.map(formatDate).join(', ')}${why && `; ${why}`}`);
      return delay({ changed: changed.length });
    },

    async approveRoster(month, version) {
      require('roster.manage');
      const m = monthOf(month);
      if (m.status === 'approved') throw new ApiError('ALREADY_APPROVED', 'График уже утверждён.');
      if (m.version !== version) throw new ApiError('VERSION_CONFLICT', 'График изменился, пока вы его проверяли. Обновите страницу.');
      const entries = Object.entries(m.days).flatMap(([id, days]) => Object.values(days).map((cell) => ({ e: members().find((x) => x.id === id)!, cell })));
      if (!entries.some((x) => x.cell.kind === 'work')) throw invalid('В графике нет ни одной смены.');
      const moved = entries.find((x) => x.cell.kind === 'work' && x.cell.position !== x.e.position);
      if (moved) throw new ApiError('POSITION_CHANGED', `${shortNameOf(moved.e)}: должность изменилась. Поставьте смены заново.`);
      m.status = 'approved';
      m.approvedAt = DEMO_NOW;
      m.approvedBy = who();
      m.plan = structuredClone(m.days);
      m.version += 1;
      rebuild();
      audit('roster.approve', month);
      return delay(undefined);
    },
  };

  /** Прошедшие смены остаются, идущая заканчивается сейчас, будущие снимаются. В табеле это изменения с причиной «Увольнение». */
  const endShifts = (employeeId: string) => {
    const now = clinicParts(DEMO_NOW).minuteOfDay;
    for (const m of months.values()) {
      let touched = false;
      for (const [date, before] of Object.entries(m.days[employeeId] ?? {})) {
        if (date < DEMO_TODAY) continue;
        let after: RosterCell | null = null;
        if (date === DEMO_TODAY) {
          if (before.kind !== 'work') continue;
          const done = before.shifts.filter((s) => s.from < now).map((s) => ({ ...s, to: Math.min(s.to, now) }));
          after = done.length > 0 ? { ...before, shifts: done } : null;
          if (sameCell(before, after)) continue;
        }
        put(m, employeeId, date, after);
        if (m.status === 'approved') correction(m, { employeeId, date, before, after, reason: DISMISS_REASON });
        touched = true;
      }
      if (touched) m.version += 1;
    }
    rebuild();
  };

  /** Стоит ли человек в каком-либо графике врачом: тогда он остаётся врачом в истории. */
  const isScheduledDoctor = (id: string) =>
    [...months.values()].some((m) => [m.days, m.plan].some((x) => Object.values(x[id] ?? {}).some((c) => c.kind === 'work' && c.position === 'doctor')));

  /** Утверждённые месяцы для расчёта зарплаты: план и табель как есть. */
  const timesheets = () => [...months.values()].filter((m) => m.status === 'approved').map(({ month, plan, days }) => ({ month, plan, days }));

  return { api, endShifts, isScheduledDoctor, timesheets };
}
