import type { RosterView } from '../../data/contract';
import { ABSENCES, cellText, hoursText, rosterTotals, type RosterCell, sameCell, shiftText } from '../../domain/roster';
import { formatDay, weekdayMon0 } from '../../domain/time';
import type { Room } from '../../domain/types';
import s from './roster.module.css';

const WEEKDAYS = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];

/** Месяц целиком: строка — сотрудник, колонка — день. Отметка в углу — табель отличается от плана. */
export function RosterGrid({
  view,
  dates,
  today,
  rooms,
  onPick,
}: {
  view: RosterView;
  dates: string[];
  today: string;
  rooms: Room[];
  /** Нет — только просмотр. */
  onPick?: (employeeId: string, date: string) => void;
}) {
  const roomName = (id: string) => rooms.find((r) => r.id === id)?.name ?? '';
  const approved = view.period.status === 'approved';
  return (
    <>
      {/* Прокрутка с клавиатуры: область фокусируется сама. */}
      <div className={s.wrap} role="region" aria-label="График по дням" tabIndex={0}>
        <table className={s.grid}>
          <caption className="visually-hidden">{approved ? 'Табель' : 'График'} по сотрудникам и дням</caption>
          <thead>
            <tr>
              <th scope="col" className={s.name}>
                Сотрудник
              </th>
              {dates.map((d) => {
                const wd = weekdayMon0(d);
                return (
                  <th key={d} scope="col" className={[wd > 4 && s.weekend, d === today && s.today].filter(Boolean).join(' ')}>
                    {Number(d.slice(8))}
                    <span>{WEEKDAYS[wd]}</span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {view.rows.map((r) => (
              <tr key={r.employeeId}>
                <th scope="row" className={s.name}>
                  {r.name}
                  <span>
                    {r.dismissedAt ? 'Уволен' : r.positionText} · {hoursText(rosterTotals(r, today).factMin)} ч
                  </span>
                </th>
                {dates.map((d) => {
                  const cell = r.days[d];
                  const changed = approved && !sameCell(cell, r.plan[d]);
                  const text = `${r.name}, ${formatDay(d)}: ${cellText(cell, roomName)}${changed ? `. По плану: ${cellText(r.plan[d], roomName)}` : ''}`;
                  return (
                    <td key={d} className={weekdayMon0(d) > 4 ? s.weekend : undefined}>
                      <button
                        type="button"
                        className={[s.cell, toneOf(cell, rooms), changed && s.changed].filter(Boolean).join(' ')}
                        aria-label={text}
                        title={text}
                        disabled={!onPick || Boolean(r.dismissedAt && d > r.dismissedAt)}
                        onClick={() => onPick?.(r.employeeId, d)}
                      >
                        <CellFace cell={cell} />
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className={s.legend} aria-label="Обозначения">
        {rooms.map((r, i) => (
          <li key={r.id}>
            <span className={`${s.swatch} ${roomTone(i)}`} /> {r.name}
          </li>
        ))}
        <li>
          <span className={`${s.swatch} ${s.noRoom}`} /> Без кабинета
        </li>
        {Object.values(ABSENCES).map((a) => (
          <li key={a.code}>
            <b>{a.code}</b> {a.label.toLowerCase()}
          </li>
        ))}
        {approved && (
          <li>
            <span className={`${s.swatch} ${s.changed}`} /> Отличается от плана
          </li>
        )}
      </ul>
    </>
  );
}

const roomTone = (index: number) => (index < 0 ? s.noRoom : [s.room1, s.room2][index % 2]);

function toneOf(cell: RosterCell | undefined, rooms: Room[]): string {
  if (!cell) return '';
  if (cell.kind !== 'work') return s.absent;
  return roomTone(rooms.findIndex((r) => r.id === cell.shifts[0].roomId));
}

function CellFace({ cell }: { cell: RosterCell | undefined }) {
  if (!cell) return null;
  if (cell.kind !== 'work') return <b>{ABSENCES[cell.kind].code}</b>;
  return cell.shifts.map((x) => <span key={x.from}>{shiftText(x)}</span>);
}
