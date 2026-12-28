import { addMinutes, clinicParts, durationMin } from './time';
import type { Appointment, Employee, Iso, Room, Shift } from './types';

/**
 * Табло для пациентов в холле. Его видят все, поэтому здесь нет ни имён, ни услуг, ни идентификаторов визитов:
 * сам факт обращения в клинику — врачебная тайна (ст. 13 323-ФЗ). Пациент узнаёт себя по времени записи и врачу:
 * двух визитов на одно время у врача не бывает.
 */
export interface Board {
  rooms: BoardRoom[];
}

export interface BoardRoom {
  id: string;
  name: string;
  doctor?: BoardDoctor;
  now: BoardNow;
  next: BoardVisit[];
}

export interface BoardDoctor {
  fullName: string;
  specialty: string;
}

export type BoardNow =
  /** seq меняется с каждым приглашением: по нему табло понимает, что пора подать сигнал. */
  | { kind: 'invite'; start: Iso; seq: number }
  | { kind: 'in_progress' }
  | { kind: 'waiting' }
  /** Смены сейчас нет, следующая начнётся позже сегодня. */
  | { kind: 'opens'; at: Iso }
  | { kind: 'closed' };

export interface BoardVisit {
  start: Iso;
  /** Указан, если принимает не тот врач, что сейчас в кабинете. */
  doctor?: BoardDoctor;
  arrived: boolean;
  /** Приём задерживается: примерное время начала. */
  delayedTo?: Iso;
}

const NEXT_LIMIT = 3;
/** Меньшую задержку не показываем: оценка грубая, а пациента она только встревожит. */
const DELAY_FROM_MIN = 10;

interface BoardSource {
  now: Iso;
  rooms: Room[];
  doctors: Employee[];
  /** Визиты и смены только за сегодня. */
  appointments: Appointment[];
  shifts: Shift[];
}

const ms = (iso: Iso) => new Date(iso).getTime();
const later = (a: Iso, b: Iso) => (ms(a) > ms(b) ? a : b);

export function buildBoard({ now, rooms, doctors, appointments, shifts }: BoardSource): Board {
  const doctorOf = (id?: string): BoardDoctor | undefined => {
    const d = doctors.find((x) => x.id === id);
    return d && { fullName: d.fullName, specialty: d.specialty };
  };

  return {
    rooms: rooms.map((room) => {
      const visits = appointments.filter((a) => a.roomId === room.id).sort((a, b) => ms(a.start) - ms(b.start));
      const comingShifts = shifts.filter((s) => s.roomId === room.id && ms(s.end) > ms(now)).sort((a, b) => ms(a.start) - ms(b.start));
      const inChair = visits.find((a) => a.status === 'in_chair');
      const invited = visits.find((a) => a.status === 'arrived' && a.called);
      const shift = comingShifts[0];
      const doctorId = (inChair ?? invited)?.doctorId ?? shift?.doctorId;

      const next = visits.filter(
        // Не пришёл и время вышло: администратор ещё не отметил неявку, но ждать этого визита уже незачем.
        (a) => a !== invited && (a.status === 'arrived' || (['booked', 'confirmed'].includes(a.status) && ms(a.end) > ms(now))),
      );

      return {
        id: room.id,
        name: room.name,
        doctor: doctorOf(doctorId),
        now: currentState(now, shift, next.some((a) => a.status === 'arrived'), inChair, invited),
        next: withDelays(next, now, inChair ?? invited)
          .slice(0, NEXT_LIMIT)
          .map(({ visit, delayedTo }) => ({
            start: visit.start,
            doctor: visit.doctorId === doctorId ? undefined : doctorOf(visit.doctorId),
            arrived: visit.status === 'arrived',
            delayedTo,
          })),
      };
    }),
  };
}

function currentState(now: Iso, shift: Shift | undefined, someoneWaits: boolean, inChair?: Appointment, invited?: Appointment): BoardNow {
  if (inChair) return { kind: 'in_progress' };
  if (invited) return { kind: 'invite', start: invited.start, seq: invited.called!.seq };
  if (shift && ms(shift.start) <= ms(now)) return { kind: 'waiting' };
  if (shift) return { kind: 'opens', at: shift.start };
  // Смена кончилась, но пациент ещё ждёт: «приём окончен» отправило бы его домой.
  return someoneWaits ? { kind: 'waiting' } : { kind: 'closed' };
}

/** Визиты идут друг за другом: задержка текущего сдвигает следующие, пока её не съест окно в расписании. */
function withDelays(visits: Appointment[], now: Iso, current?: Appointment): { visit: Appointment; delayedTo?: Iso }[] {
  // Начали позже — и закончат позже: считаем от фактического начала. Приглашённый начнёт сейчас.
  let freeAt = current ? later(now, addMinutes(current.startedAt ?? now, durationMin(current.start, current.end))) : now;
  return visits.map((visit) => {
    // Опоздавший, который не пришёл, очередь не держит.
    if (visit.status !== 'arrived' && ms(visit.start) < ms(now)) return { visit };
    const expected = roundUp5(later(freeAt, visit.start));
    freeAt = addMinutes(expected, durationMin(visit.start, visit.end));
    return { visit, delayedTo: durationMin(visit.start, expected) >= DELAY_FROM_MIN ? expected : undefined };
  });
}

function roundUp5(iso: Iso): Iso {
  return addMinutes(iso, (5 - (clinicParts(iso).minuteOfDay % 5)) % 5);
}
