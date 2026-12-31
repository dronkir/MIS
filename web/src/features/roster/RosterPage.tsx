import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useSession } from '../../app/session';
import { fatal } from '../../data/connection';
import { useDirectory, useRoster } from '../../data/queries';
import { ABSENCES, type AbsenceKind, cellText, hoursText, monthDates, rosterTotals, shiftMonth } from '../../domain/roster';
import { formatDate, formatDayMonth, formatMonth, hhmm } from '../../domain/time';
import { Badge, Button, Callout, Empty, ErrorState, Loading, PageHeader, Table } from '../../ui';
import shared from '../shared/backoffice.module.css';
import { ApproveModal } from './ApproveModal';
import { ChangeModal } from './ChangeModal';
import s from './roster.module.css';
import { RosterGrid } from './RosterGrid';
import { type RosterForm, useRosterPrint } from './RosterPrint';

/** ГРФ: график месяца, который после утверждения становится табелем. Черновик ведёт, утверждает и правит табель управляющая. */
export function RosterPage() {
  const { today, can } = useSession();
  const params = useParams();
  const navigate = useNavigate();
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month ?? '') ? params.month! : today.slice(0, 7);
  const roster = useRoster(month);
  const dir = useDirectory();
  const sheet = useRosterPrint();
  const [editing, setEditing] = useState<{ employeeId: string; date: string }>();
  const [filling, setFilling] = useState(false);
  const [approving, setApproving] = useState(false);

  if (roster.isLoading || dir.isLoading) return <Loading />;
  if (fatal(roster.error) || fatal(dir.error) || !roster.data || !dir.data) return <ErrorState error={roster.error ?? dir.error} />;

  const view = roster.data;
  const { period } = view;
  const approved = period.status === 'approved';
  const canManage = can('roster.manage');
  const canChange = canManage || !approved;
  const rooms = dir.data.rooms;
  const roomName = (id: string) => rooms.find((r) => r.id === id)?.name ?? '';
  const nameOf = (id: string) => view.rows.find((r) => r.employeeId === id)?.name ?? '—';
  const go = (step: number) => navigate(`/roster/${shiftMonth(month, step)}`, { replace: true });
  const print = (form: RosterForm) => sheet.print({ form, view, rooms, today, clinicAddress: dir.data!.clinicAddress });
  const absenceKinds = Object.keys(ABSENCES) as AbsenceKind[];

  return (
    <>
      <PageHeader title="График и табель" />
      <div className={shared.panel}>
        <div className={shared.toolbar}>
          <div className={s.month}>
            <Button aria-label="Предыдущий месяц" onClick={() => go(-1)}>
              ‹
            </Button>
            <h2 aria-live="polite">{formatMonth(`${month}-01`)}</h2>
            <Button aria-label="Следующий месяц" onClick={() => go(1)}>
              ›
            </Button>
            {approved ? <Badge tone="ok">Табель</Badge> : <Badge tone="warn">Черновик графика</Badge>}
          </div>
          <div className={shared.toolbarEnd}>
            <Button onClick={() => print('schedule')}>Печать графика</Button>
            {approved && <Button onClick={() => print('timesheet')}>Печать табеля</Button>}
            {canChange && <Button onClick={() => setFilling(true)}>{approved ? 'Изменить несколько дней' : 'Заполнить дни'}</Button>}
            {!approved && (
              <Button variant="primary" onClick={() => setApproving(true)}>
                {canManage ? 'Утвердить график' : 'Проверить график'}
              </Button>
            )}
          </div>
        </div>
        <p className={s.note}>
          {approved
            ? `График утверждён ${formatDate(period.approvedAt!)} (${period.approvedBy}). ${canManage ? 'Любое изменение требует причины, исходный план сохраняется.' : 'Менять табель может только управляющая.'}`
            : `Пока это черновик: меняйте свободно. ${canManage ? '' : 'Утверждает график управляющая. '}Запись пациентов на этот месяц откроется после утверждения.`}
        </p>

        {view.strandedVisits.length > 0 && (
          <Callout tone="danger" title="Пациенты записаны, а врача нет в смене">
            <ul className={shared.list}>
              {view.strandedVisits.map((v) => (
                <li key={v.id}>
                  {formatDayMonth(v.start)}, {hhmm(v.start)}: {v.patientName}, врач {v.doctorName}{' '}
                  <Button variant="ghost" onClick={() => navigate(`/schedule?date=${v.start.slice(0, 10)}&visit=${v.id}`)}>
                    Открыть в расписании
                  </Button>
                </li>
              ))}
            </ul>
          </Callout>
        )}

        <RosterGrid view={view} dates={monthDates(month)} today={today} rooms={rooms} onPick={canChange ? (employeeId, date) => setEditing({ employeeId, date }) : undefined} />

        <section className={shared.panel} aria-labelledby="roster-totals">
          <h2 id="roster-totals" className={s.h2}>
            Итоги месяца
          </h2>
          <Table caption="Часы и отсутствия по сотрудникам">
            <thead>
              <tr>
                <th>Сотрудник</th>
                {approved && <th>По плану, ч</th>}
                <th>{approved ? 'По табелю, ч' : 'По графику, ч'}</th>
                {approved && <th>Отклонение, ч</th>}
                {approved && <th>До сегодня, ч</th>}
                <th>Рабочих дней</th>
                {absenceKinds.map((k) => (
                  <th key={k}>
                    <abbr title={ABSENCES[k].label}>{ABSENCES[k].code}</abbr>, дн.
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.rows.map((r) => {
                const t = rosterTotals(r, today);
                const diff = t.factMin - t.planMin;
                return (
                  <tr key={r.employeeId}>
                    <td>
                      <span className={shared.strong}>{r.name}</span>
                      <span className={shared.muted}>{r.positionText}</span>
                    </td>
                    {approved && <td>{hoursText(t.planMin)}</td>}
                    <td>{hoursText(t.factMin)}</td>
                    {approved && <td className={diff ? shared.strong : undefined}>{diff > 0 ? `+${hoursText(diff)}` : hoursText(diff)}</td>}
                    {approved && <td>{hoursText(t.workedMin)}</td>}
                    <td>{t.workDays}</td>
                    {absenceKinds.map((k) => (
                      <td key={k}>{t.absences[k] || '—'}</td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </section>

        {approved && canManage && (
          <section className={shared.panel} aria-labelledby="roster-corrections">
            <h2 id="roster-corrections" className={s.h2}>
              Изменения после утверждения
            </h2>
            {view.corrections.length === 0 ? (
              <Empty>Изменений нет: табель совпадает с планом.</Empty>
            ) : (
              <Table caption="Изменения табеля с причинами">
                <thead>
                  <tr>
                    <th>День</th>
                    <th>Сотрудник</th>
                    <th>Было</th>
                    <th>Стало</th>
                    <th>Причина</th>
                    <th>Кто и когда</th>
                  </tr>
                </thead>
                <tbody>
                  {view.corrections.map((c) => (
                    <tr key={c.id}>
                      <td>{formatDayMonth(c.date)}</td>
                      <td>{nameOf(c.employeeId)}</td>
                      <td>{cellText(c.before, roomName)}</td>
                      <td>{cellText(c.after, roomName)}</td>
                      <td>
                        {c.reason}
                        {c.comment && <span className={shared.muted}>{c.comment}</span>}
                      </td>
                      <td>
                        {c.who}
                        <span className={shared.muted}>
                          {formatDate(c.at)}, {hhmm(c.at)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </section>
        )}
      </div>

      {(editing || filling) && (
        <ChangeModal
          view={view}
          rooms={rooms}
          day={editing}
          onClose={() => {
            setEditing(undefined);
            setFilling(false);
          }}
        />
      )}
      {sheet.portal}
      {approving && <ApproveModal view={view} onClose={() => setApproving(false)} />}
    </>
  );
}
