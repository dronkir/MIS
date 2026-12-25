/**
 * НПМ-01: напоминания не отправляются с 22:00 до 9:00 по времени клиники.
 * Если расчётное время попадает в тихие часы, отправка сдвигается на ближайшие 9:00,
 * но не позже начала визита. Если сдвиг невозможен — напоминание пропускается (null).
 */
export interface QuietHours {
  /** Начало тихих часов, минуты от полуночи (22:00 = 1320) */
  startMin: number;
  /** Конец тихих часов, минуты от полуночи (09:00 = 540) */
  endMin: number;
}

export const DEFAULT_QUIET_HOURS: QuietHours = { startMin: 22 * 60, endMin: 9 * 60 };

/** Сейчас тихие часы: очередь ждёт утра. */
export function inQuietHours(at: Date, tzOffsetMin: number, quiet: QuietHours): boolean {
  const local = new Date(at.getTime() + tzOffsetMin * 60_000);
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  return quiet.startMin > quiet.endMin ? minute >= quiet.startMin || minute < quiet.endMin : minute >= quiet.startMin && minute < quiet.endMin;
}

/** Смещение часового пояса клиники в минутах (Москва = +180). Россия без перехода на летнее время. */
export function scheduleReminder(
  visitStart: Date,
  minutesBefore: number,
  tzOffsetMin: number,
  quiet: QuietHours = DEFAULT_QUIET_HOURS,
): Date | null {
  const planned = new Date(visitStart.getTime() - minutesBefore * 60_000);
  const local = new Date(planned.getTime() + tzOffsetMin * 60_000);
  if (!inQuietHours(planned, tzOffsetMin, quiet)) return planned;

  // ближайший конец тихих часов в локальном времени
  const shiftedLocal = new Date(local);
  shiftedLocal.setUTCHours(Math.floor(quiet.endMin / 60), quiet.endMin % 60, 0, 0);
  if (shiftedLocal.getTime() <= local.getTime()) shiftedLocal.setUTCDate(shiftedLocal.getUTCDate() + 1);
  const shifted = new Date(shiftedLocal.getTime() - tzOffsetMin * 60_000);

  return shifted.getTime() < visitStart.getTime() ? shifted : null;
}
