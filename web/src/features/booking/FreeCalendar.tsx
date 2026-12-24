import type { FreeDay, FreeSlot } from '../../domain/schedule';
import { addDays, formatDay, formatMonth, hhmm, monthEnd, monthStart, weekdayMon0 } from '../../domain/time';
import { Button, Callout, Loading } from '../../ui';
import w from './wizard.module.css';

const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
/** До стольких мест день считается почти занятым. */
const FEW = 2;

/** «1 место, 2 места, 5 мест» */
function places(n: number): string {
  const d = n % 10;
  const h = n % 100;
  return `${n} ${d === 1 && h !== 11 ? 'место' : d >= 2 && d <= 4 && (h < 12 || h > 14) ? 'места' : 'мест'}`;
}

/** Календарь записи: нажать можно только на день, где визит нужной длины действительно помещается. */
export function FreeCalendar({
  month,
  days,
  loading,
  today,
  minutes,
  selected,
  doctorName,
  onMonth,
  onDate,
  onSlot,
  onAnyDoctor,
}: {
  month: string;
  days: FreeDay[];
  loading: boolean;
  today: string;
  minutes: number;
  selected: string;
  doctorName: (id: string) => string;
  onMonth: (month: string) => void;
  onDate: (date: string) => void;
  onSlot: (slot: FreeSlot) => void;
  /** Есть, когда выбран конкретный врач: снять это ограничение. */
  onAnyDoctor?: () => void;
}) {
  const byDate = new Map(days.map((d) => [d.date, d]));
  const last = monthEnd(month);
  const dates: string[] = [];
  for (let d = month; d <= last; d = addDays(d, 1)) dates.push(d);
  const nearest = days.filter((d) => d.slots.length > 0).slice(0, 3);
  const next = addDays(last, 1);

  return (
    <div className={w.calendar}>
      {nearest.length > 0 && (
        <div className={w.nearest}>
          <span className={w.label}>Ближайшее время</span>
          {nearest.map(({ slots: [x], date }) => (
            <Button key={date} onClick={() => onSlot(x)}>
              {formatDay(date)}, {hhmm(x.start)} · {doctorName(x.doctorId)}
            </Button>
          ))}
        </div>
      )}
      <div className={w.monthNav}>
        <Button aria-label="Предыдущий месяц" disabled={month <= monthStart(today)} onClick={() => onMonth(monthStart(addDays(month, -1)))}>
          ‹
        </Button>
        <b aria-live="polite">{formatMonth(month)}</b>
        <Button aria-label="Следующий месяц" onClick={() => onMonth(next)}>
          ›
        </Button>
        <span className={w.note}>Сколько визитов по {minutes} мин ещё поместится</span>
      </div>
      {loading ? (
        <Loading what="Ищу свободное время" />
      ) : (
        <>
          {nearest.length === 0 && (
            <Callout tone="warn" title={`${formatMonth(month)}: свободного времени нет`}>
              <span>{days.some((d) => d.working) ? 'Все смены заняты.' : 'Смен нет: график на этот месяц ещё не утверждён, или врач не работает.'}</span>
              <span className={w.nav}>
                {onAnyDoctor && <Button onClick={onAnyDoctor}>Показать всех врачей</Button>}
                <Button onClick={() => onMonth(next)}>Следующий месяц ›</Button>
              </span>
            </Callout>
          )}
          <div className={w.grid}>
            {WEEKDAYS.map((x) => (
              <div key={x} className={w.weekday} aria-hidden="true">
                {x}
              </div>
            ))}
            {Array.from({ length: weekdayMon0(month) }, (_, i) => (
              <div key={`pad-${i}`} />
            ))}
            {dates.map((date) => {
              const d = byDate.get(date);
              const isFree = Boolean(d && d.slots.length > 0);
              const text = date < today ? '' : isFree ? places(d!.capacity) : d?.working ? 'занято' : 'нет приёма';
              return (
                <button
                  key={date}
                  type="button"
                  disabled={!isFree}
                  aria-pressed={date === selected}
                  aria-label={`${formatDay(date)}: ${text || 'прошло'}`}
                  className={[w.day, isFree && (d!.capacity <= FEW ? w.few : w.free), date === today && w.today, date === selected && w.selected].filter(Boolean).join(' ')}
                  onClick={() => onDate(date)}
                >
                  <span className={w.dayNumber}>{Number(date.slice(8))}</span>
                  <span>{text}</span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
