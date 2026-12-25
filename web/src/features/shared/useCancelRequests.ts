import { useSession } from '../../app/session';
import type { AppointmentView } from '../../data/contract';
import { useRange } from '../../data/queries';
import { MOVABLE_STATUSES } from '../../domain/appointment';
import { addDays } from '../../domain/time';

/** Первое напоминание уходит не раньше чем за неделю до визита (предел настройки). */
const AHEAD_DAYS = 7;

/**
 * Пациенты, которые ответили на напоминание «отменить». Обычно это завтрашние визиты,
 * поэтому сегодняшнего дня журнала записи мало.
 */
export function useCancelRequests(): AppointmentView[] {
  const { today, can } = useSession();
  const range = useRange(today, addDays(today, AHEAD_DAYS), can('appointment.manage'));
  return (range.data ?? [])
    .flatMap((d) => d.appointments)
    .filter((a) => a.cancelRequestedAt && MOVABLE_STATUSES.includes(a.status))
    .sort((a, b) => a.start.localeCompare(b.start));
}
