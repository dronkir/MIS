import type { FreeDayDto, FreeSlotDto } from './schedule.dto';

/** Начала визитов предлагаются с шагом 15 минут. */
const STEP = 15 * 60_000;

/** Время — миллисекунды эпохи. */
export interface Busy {
  doctorId: string;
  roomId: string;
  start: number;
  end: number;
}
export type Closed = Omit<Busy, 'doctorId'>;

/**
 * Свободное время одного дня (КЦ-02). Те же правила, что у экрана записи (web/src/domain/schedule.ts):
 * их совпадение проверяет test/free-time-match-web.test.ts.
 */
export function freeDay(date: string, durationMin: number, now: number, visits: Busy[], shifts: Busy[], breaks: Closed[], skip?: { start: number; roomId: string }): FreeDayDto {
  const length = durationMin * 60_000;
  const slots: (FreeSlotDto & { at: number })[] = [];
  let capacity = 0;
  for (const s of shifts) {
    const closed = [...breaks.filter((b) => b.roomId === s.roomId), ...visits.filter((v) => v.roomId === s.roomId || v.doctorId === s.doctorId)];
    let busyUntil = 0;
    for (let t = Math.max(s.start, Math.ceil(now / STEP) * STEP); t + length <= s.end; t += STEP) {
      // При переносе прежнее время не предлагаем: это не перенос.
      if (skip && t === skip.start && s.roomId === skip.roomId) continue;
      if (closed.some((c) => t < c.end && c.start < t + length)) continue;
      slots.push({ at: t, start: new Date(t).toISOString(), doctorId: s.doctorId, roomId: s.roomId });
      if (t >= busyUntil) {
        capacity += 1;
        busyUntil = t + length;
      }
    }
  }
  return { date, working: shifts.length > 0, slots: slots.sort((a, b) => a.at - b.at).map(({ at: _, ...x }) => x), capacity };
}
