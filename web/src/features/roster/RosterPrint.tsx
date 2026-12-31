import { useCallback } from 'react';
import type { RosterView } from '../../data/contract';
import { ABSENCES, type AbsenceKind, cellMinutes, hoursText, monthDates, rosterTotals, type RosterCell, type RosterRow, sameCell, shiftText } from '../../domain/roster';
import { formatDate, formatDayMonth, formatMonth, weekdayMon0 } from '../../domain/time';
import type { Room } from '../../domain/types';
import { usePrintSheet } from '../shared/printSheet';
import s from './RosterPrint.module.css';

const WEEKDAYS = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
const ABSENCE_KINDS = Object.keys(ABSENCES) as AbsenceKind[];

export type RosterForm = 'schedule' | 'timesheet';

export interface RosterSheetData {
  /** График — на стену и под подпись; табель — часы и отсутствия для бухгалтера, только после утверждения. */
  form: RosterForm;
  view: RosterView;
  rooms: Room[];
  today: string;
  clinicAddress: string;
}

export function RosterSheet({ form, view, rooms, today, clinicAddress }: RosterSheetData) {
  const { period } = view;
  // Кого в график не ставят (например, руководитель), того на листе нет: иначе в табеле был бы месяц выходных.
  const rows = view.rows.filter((r) => Object.keys(r.days).length + Object.keys(r.plan).length > 0);
  const dates = monthDates(period.month);
  const month = formatMonth(dates[0]);
  const timesheet = form === 'timesheet';
  const approved = period.status === 'approved';
  const title = timesheet ? 'Табель учёта рабочего времени' : 'График работы';
  const totals = rows.map((r) => rosterTotals(r, today));
  const planFrom = dates.find((d) => d >= today);
  const changed = (r: RosterRow, d: string) => approved && !sameCell(r.days[d], r.plan[d]);

  return (
    <article className={s.sheet} aria-label={`${title}: ${month}`}>
      <header className={s.head}>
        <div>
          <h1>
            {title}: {month}
          </h1>
          <p>[НАИМЕНОВАНИЕ КЛИНИКИ], {clinicAddress}</p>
        </div>
        <div className={s.approval}>
          {approved ? (
            <>
              {timesheet ? 'График утверждён' : 'Утверждён'} {formatDate(period.approvedAt!)} ({period.approvedBy})
              {!timesheet && (
                <>
                  <br />
                  Подпись ____________________
                </>
              )}
            </>
          ) : (
            <b>ЧЕРНОВИК, не утверждён</b>
          )}
        </div>
      </header>

      <table className={s.table}>
        <thead>
          <tr>
            <th className={s.name}>Сотрудник</th>
            {dates.map((d) => (
              <th key={d} className={weekdayMon0(d) > 4 ? s.weekend : undefined}>
                {Number(d.slice(8))}
                <span>{WEEKDAYS[weekdayMon0(d)]}</span>
              </th>
            ))}
            {timesheet && <th className={s.total}>Дней</th>}
            <th className={s.total}>Часов</th>
            {timesheet ? (
              ABSENCE_KINDS.map((k) => (
                <th key={k} className={s.total}>
                  {ABSENCES[k].code}
                </th>
              ))
            ) : (
              <th className={s.sign}>Ознакомлен: подпись, дата</th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.employeeId}>
              <th className={s.name}>
                {r.name}
                <span>{r.positionText}</span>
              </th>
              {dates.map((d) => (
                <td key={d} className={[weekdayMon0(d) > 4 && s.weekend, !timesheet && changed(r, d) && s.changed].filter(Boolean).join(' ')}>
                  {timesheet ? <TimesheetFace cell={r.days[d]} /> : <ScheduleFace cell={r.days[d]} rooms={rooms} />}
                </td>
              ))}
              {timesheet && <td>{totals[i].workDays}</td>}
              <td>
                <b>{hoursText(totals[i].factMin)}</b>
              </td>
              {timesheet ? ABSENCE_KINDS.map((k) => <td key={k}>{totals[i].absences[k] || ''}</td>) : <td />}
            </tr>
          ))}
        </tbody>
      </table>

      <p className={s.legend}>
        {timesheet
          ? `Я — работа, под ней часы; В — выходной; ${ABSENCE_KINDS.map((k) => `${ABSENCES[k].code} — ${ABSENCES[k].label.toLowerCase()}`).join('; ')}.`
          : `${rooms.map((r, i) => `К${i + 1} — ${r.name}`).join('; ')}; ОТ — отпуск; × — не работает; пустая клетка — выходной.${
              rows.some((r) => dates.some((d) => changed(r, d))) ? ' Рамкой отмечены дни, изменённые после утверждения.' : ''
            }`}
      </p>
      {timesheet && planFrom && (
        <p className={s.legend}>
          <b>Месяц не закончен.</b> Дни с {formatDayMonth(planFrom)} указаны по плану. Для расчёта зарплаты напечатайте табель после конца месяца.
        </p>
      )}

      <div className={s.signs}>
        {(timesheet ? ['Составил', 'Руководитель', 'Бухгалтер'] : ['Составил']).map((who) => (
          <div key={who}>
            {who} <span className={s.line} />
            <small>подпись, расшифровка, дата</small>
          </div>
        ))}
        <div className={s.printed}>Напечатано {formatDate(today)}</div>
      </div>
    </article>
  );
}

function ScheduleFace({ cell, rooms }: { cell: RosterCell | undefined; rooms: Room[] }) {
  if (!cell) return null;
  // Лист висит на виду: причину отсутствия, кроме отпуска, коллегам не показываем.
  if (cell.kind !== 'work') return <>{cell.kind === 'vacation' ? ABSENCES.vacation.code : '×'}</>;
  const room = (id?: string) => {
    const n = rooms.findIndex((r) => r.id === id);
    return n < 0 ? '' : `К${n + 1}`;
  };
  return cell.shifts.map((x, i) => (
    <span key={x.from}>
      {shiftText(x)}
      {/* Кабинет один на весь день — пишем его один раз. */}
      {x.roomId !== cell.shifts[i + 1]?.roomId && room(x.roomId) && <small>{room(x.roomId)}</small>}
    </span>
  ));
}

function TimesheetFace({ cell }: { cell: RosterCell | undefined }) {
  if (!cell) return <>В</>;
  if (cell.kind !== 'work') return <b>{ABSENCES[cell.kind].code}</b>;
  return (
    <>
      Я<span>{hoursText(cellMinutes(cell))}</span>
    </>
  );
}

/** Печать графика или табеля на A4 альбомно, без остальной страницы. */
export function useRosterPrint() {
  const { print, portal } = usePrintSheet('roster');
  return { print: useCallback((data: RosterSheetData) => print(<RosterSheet {...data} />), [print]), portal };
}
