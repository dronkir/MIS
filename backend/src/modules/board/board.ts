import type { AppointmentStatus } from '../schedule/schedule.dto';

/**
 * Табло для пациентов (ТБЛ-02…06). Правила те же, что в web/src/domain/board.ts, совпадение держит
 * test/board-match-web.test.ts. Табло видят все: ни имён, ни услуг, ни id визитов в ответе быть не должно.
 * Время — миллисекунды.
 */
export interface BoardDoctor {
  fullName: string;
  specialty: string;
}
export interface BoardRoom {
  id: string;
  name: string;
  doctor?: BoardDoctor;
  now: BoardNow;
  next: { start: number; doctor?: BoardDoctor; arrived: boolean; delayedTo?: number }[];
}
export interface BoardNow {
  kind: 'invite' | 'in_progress' | 'waiting' | 'opens' | 'closed';
  /** Приглашение: на какое время записан и номер сигнала. */
  start?: number;
  seq?: number;
  /** Когда начнётся ближайшая смена. */
  at?: number;
}
export interface BoardSourceVisit {
  doctorId: string;
  roomId: string;
  start: number;
  end: number;
  status: AppointmentStatus;
  startedAt?: number;
  calledSeq?: number;
}
export interface BoardShift {
  doctorId: string;
  roomId: string;
  start: number;
  end: number;
}

const MIN = 60_000;
const NEXT_LIMIT = 3;
/** Меньшую задержку не показываем: оценка грубая, а пациента она только встревожит. */
const DELAY_FROM = 10 * MIN;
const byStart = (a: { start: number }, b: { start: number }) => a.start - b.start;

/** Визиты и смены — только за сегодня. */
export function buildBoard(now: number, rooms: { id: string; name: string }[], doctors: Map<string, BoardDoctor>, visits: BoardSourceVisit[], shifts: BoardShift[]): BoardRoom[] {
  return rooms.map((room) => {
    const own = visits.filter((v) => v.roomId === room.id).sort(byStart);
    const [shift] = shifts.filter((s) => s.roomId === room.id && s.end > now).sort(byStart);
    const inChair = own.find((v) => v.status === 'in_chair');
    const invited = own.find((v) => v.status === 'arrived' && v.calledSeq !== undefined);
    const doctorId = (inChair ?? invited ?? shift)?.doctorId;
    // Не пришёл и время вышло: администратор ещё не отметил неявку, но ждать этого визита уже незачем.
    const next = own.filter((v) => v !== invited && (v.status === 'arrived' || (['booked', 'confirmed'].includes(v.status) && v.end > now)));
    return {
      id: room.id,
      name: room.name,
      doctor: doctorId ? doctors.get(doctorId) : undefined,
      now: state(now, shift, next.some((v) => v.status === 'arrived'), inChair, invited),
      next: withDelays(next, now, inChair ?? invited)
        .slice(0, NEXT_LIMIT)
        .map(({ visit, delayedTo }) => ({
          start: visit.start,
          doctor: visit.doctorId === doctorId ? undefined : doctors.get(visit.doctorId),
          arrived: visit.status === 'arrived',
          delayedTo,
        })),
    };
  });
}

function state(now: number, shift: BoardShift | undefined, someoneWaits: boolean, inChair?: BoardSourceVisit, invited?: BoardSourceVisit): BoardNow {
  if (inChair) return { kind: 'in_progress' };
  if (invited) return { kind: 'invite', start: invited.start, seq: invited.calledSeq };
  if (shift && shift.start <= now) return { kind: 'waiting' };
  if (shift) return { kind: 'opens', at: shift.start };
  // Смена кончилась, но пациент ещё ждёт: «приём окончен» отправило бы его домой.
  return { kind: someoneWaits ? 'waiting' : 'closed' };
}

/** Визиты идут друг за другом: задержка текущего сдвигает следующие, пока её не съест окно в расписании. */
function withDelays(visits: BoardSourceVisit[], now: number, current?: BoardSourceVisit): { visit: BoardSourceVisit; delayedTo?: number }[] {
  // Начали позже — и закончат позже: считаем от фактического начала. Приглашённый начнёт сейчас.
  let freeAt = current ? Math.max(now, (current.startedAt ?? now) + current.end - current.start) : now;
  return visits.map((visit) => {
    // Опоздавший, который не пришёл, очередь не держит.
    if (visit.status !== 'arrived' && visit.start < now) return { visit };
    const expected = Math.ceil(Math.max(freeAt, visit.start) / (5 * MIN)) * 5 * MIN;
    freeAt = expected + visit.end - visit.start;
    return { visit, delayedTo: expected - visit.start >= DELAY_FROM ? expected : undefined };
  });
}
