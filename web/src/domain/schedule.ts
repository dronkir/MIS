import { holdsSlot } from './appointment';
import { addMinutes, clinicParts, hhmm, overlaps } from './time';
import type { Appointment, Iso, RoomBlock, Shift } from './types';

export interface SlotRequest {
  roomId: string;
  start: Iso;
  durationMin: number;
  /** При переносе существующей записи — её id, чтобы она не конфликтовала сама с собой. */
  ignoreAppointmentId?: string;
}

/** Задним числом визит не вносят и не переносят: это исказило бы табель и отчёты. */
export const PAST_DATE_TEXT = 'Этот день уже прошёл. Выберите сегодняшний или будущий.';

export type SlotProblem =
  | { code: 'NO_SHIFT'; message: string }
  | { code: 'AFTER_SHIFT_END'; message: string }
  | { code: 'ROOM_BLOCKED'; message: string }
  | { code: 'APPOINTMENT_OVERLAP'; message: string };

export interface SlotCheck {
  shift?: Shift;
  problems: SlotProblem[];
}

/**
 * РАС-04 на клиенте: подсказка до отправки. Окончательную проверку делает сервер
 * (EXCLUDE-ограничение в БД), клиент только не даёт отправить заведомо плохую запись.
 */
export function checkSlot(req: SlotRequest, appointments: Appointment[], shifts: Shift[], blocks: RoomBlock[]): SlotCheck {
  const end = addMinutes(req.start, req.durationMin);
  const shift = shifts.find(
    (s) => s.roomId === req.roomId && new Date(s.start) <= new Date(req.start) && new Date(req.start) < new Date(s.end),
  );
  const problems: SlotProblem[] = [];

  if (!shift) {
    problems.push({ code: 'NO_SHIFT', message: 'В это время в кабинете нет смены врача.' });
    return { problems };
  }
  if (new Date(end) > new Date(shift.end)) {
    problems.push({
      code: 'AFTER_SHIFT_END',
      message: `Визит заканчивается в ${hhmm(end)}, а смена врача — в ${hhmm(shift.end)}.`,
    });
  }
  const block = blocks.find((b) => b.roomId === req.roomId && overlaps(req.start, end, b.start, b.end));
  if (block) {
    problems.push({ code: 'ROOM_BLOCKED', message: `${block.reason}: ${hhmm(block.start)}–${hhmm(block.end)}.` });
  }
  const clash = appointments.find(
    (a) =>
      a.id !== req.ignoreAppointmentId &&
      holdsSlot(a) &&
      (a.roomId === req.roomId || a.doctorId === shift.doctorId) &&
      overlaps(req.start, end, a.start, a.end),
  );
  if (clash) {
    problems.push({
      code: 'APPOINTMENT_OVERLAP',
      message: `${req.durationMin} минут не помещаются: в ${hhmm(clash.start)} ${clash.roomId === req.roomId ? 'в этом кабинете' : 'у этого врача'} уже есть визит.`,
    });
  }
  return { shift, problems };
}

/**
 * Предстоящие визиты, у которых врача нет в смене в этом кабинете: заболел, ушёл в отпуск, поменялся сменой.
 * Такой визит остаётся в записи, и его нужно перенести или отменить.
 */
export function visitsOutsideShift<T extends Appointment>(appointments: T[], shifts: Shift[], now: Iso): T[] {
  return appointments.filter(
    (a) =>
      ['booked', 'confirmed'].includes(a.status) &&
      new Date(a.start) > new Date(now) &&
      !shifts.some((s) => s.doctorId === a.doctorId && s.roomId === a.roomId && new Date(s.start) <= new Date(a.start) && new Date(a.end) <= new Date(s.end)),
  );
}

/** Ближайшие свободные окна нужной длины у того же врача начиная с заданного времени (шаг 15 минут). */
export function nextFreeSlots(
  doctorId: string,
  from: Iso,
  durationMin: number,
  appointments: Appointment[],
  shifts: Shift[],
  blocks: RoomBlock[],
  limit = 2,
): { start: Iso; roomId: string }[] {
  const result: { start: Iso; roomId: string }[] = [];
  const doctorShifts = shifts
    .filter((s) => s.doctorId === doctorId && new Date(s.end) > new Date(from))
    .sort((a, b) => a.start.localeCompare(b.start));
  for (const s of doctorShifts) {
    let t = new Date(s.start) > new Date(from) ? s.start : roundUp15(from);
    while (new Date(addMinutes(t, durationMin)) <= new Date(s.end)) {
      if (checkSlot({ roomId: s.roomId, start: t, durationMin }, appointments, shifts, blocks).problems.length === 0) {
        result.push({ start: t, roomId: s.roomId });
        if (result.length >= limit) return result;
        t = addMinutes(t, durationMin);
        continue;
      }
      t = addMinutes(t, 15);
    }
  }
  return result;
}

export interface FreeSlot {
  start: Iso;
  doctorId: string;
  roomId: string;
}

export interface FreeDay {
  date: string;
  /** У подходящих врачей в этот день есть смена. */
  working: boolean;
  /** Все возможные начала визита нужной длины, шаг 15 минут. */
  slots: FreeSlot[];
  /** Сколько таких визитов ещё поместится: соседние начала пересекаются, поэтому это не число слотов. */
  capacity: number;
}

/** Свободное время одного дня. Прошедшее время не предлагается. */
export function freeDay(
  date: string,
  durationMin: number,
  now: Iso,
  appointments: Appointment[],
  shifts: Shift[],
  blocks: RoomBlock[],
  moving?: Appointment,
): FreeDay {
  const slots: FreeSlot[] = [];
  let capacity = 0;
  for (const s of shifts) {
    let busyUntil = '';
    const from = new Date(s.start) > new Date(now) ? s.start : roundUp15(now);
    for (let t = from; new Date(addMinutes(t, durationMin)) <= new Date(s.end); t = addMinutes(t, 15)) {
      // При переносе прежнее время не предлагаем: это не перенос.
      if (moving && t === moving.start && s.roomId === moving.roomId) continue;
      if (checkSlot({ roomId: s.roomId, start: t, durationMin, ignoreAppointmentId: moving?.id }, appointments, shifts, blocks).problems.length > 0) continue;
      slots.push({ start: t, doctorId: s.doctorId, roomId: s.roomId });
      if (t >= busyUntil) {
        capacity += 1;
        busyUntil = addMinutes(t, durationMin);
      }
    }
  }
  return { date, working: shifts.length > 0, slots: slots.sort((a, b) => a.start.localeCompare(b.start)), capacity };
}

function roundUp15(iso: Iso): Iso {
  const { minuteOfDay } = clinicParts(iso);
  const rem = minuteOfDay % 15;
  return rem === 0 ? iso : addMinutes(iso, 15 - rem);
}
