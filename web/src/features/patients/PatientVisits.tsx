import { useState } from 'react';
import { fatal } from '../../data/connection';
import type { AppointmentView } from '../../data/contract';
import { useDirectory, useVisitsOf } from '../../data/queries';
import { MOVABLE_STATUSES } from '../../domain/appointment';
import { formatDate, hhmm } from '../../domain/time';
import { Button, Card, Empty, ErrorState, LinkButton, Loading, Table } from '../../ui';
import { StatusBadge } from '../shared/AppointmentBadges';
import { CancelVisitModal } from '../shared/CancelVisitModal';
import s from './patient.module.css';

/** Записи пациента для оператора КЦ: найти визит по звонку и сразу перенести или отменить. */
export function PatientVisits({ patientId }: { patientId: string }) {
  const visits = useVisitsOf(patientId);
  const doctors = useDirectory().data?.employees ?? [];
  const [cancelling, setCancelling] = useState<AppointmentView | null>(null);

  if (visits.isLoading) return <Loading />;
  if (fatal(visits.error) || !visits.data) return <ErrorState error={visits.error} />;
  // Сначала то, что можно перенести или отменить, ближайшие сверху; ниже прошедшие, свежие сверху.
  const active = visits.data.filter((a) => MOVABLE_STATUSES.includes(a.status)).reverse();
  const rest = visits.data.filter((a) => !MOVABLE_STATUSES.includes(a.status));

  return (
    <div className={s.stack}>
      <Card aria-labelledby="visits-active">
        <h2 id="visits-active">Предстоящие записи</h2>
        {active.length === 0 ? (
          <span className={s.muted}>Записей нет.</span>
        ) : (
          <Table caption="Записи, которые можно перенести или отменить">
            <thead>
              <tr>
                <th>Когда</th>
                <th>Врач</th>
                <th>Услуга</th>
                <th>Статус</th>
                <th>
                  <span className="visually-hidden">Действия</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {active.map((a) => (
                <tr key={a.id}>
                  <td className={s.nowrap}>
                    {formatDate(a.start)}, {hhmm(a.start)}
                  </td>
                  <td>{doctors.find((d) => d.id === a.doctorId)?.shortName ?? '—'}</td>
                  <td>{a.title}</td>
                  <td>
                    <StatusBadge status={a.status} />
                    {a.cancelRequestedAt && <span className={s.muted}>Просит отменить</span>}
                  </td>
                  <td>
                    <div className={s.actions}>
                      <LinkButton to={`/booking?reschedule=${a.id}`}>Перенести</LinkButton>
                      <Button onClick={() => setCancelling(a)}>Отменить</Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <Card aria-labelledby="visits-past">
        <h2 id="visits-past">История записей</h2>
        {rest.length === 0 ? (
          <Empty>Прошлых визитов нет.</Empty>
        ) : (
          <Table caption="Что сделано на приёме, видят врач и администратор">
            <thead>
              <tr>
                <th>Когда</th>
                <th>Врач</th>
                <th>Статус</th>
                <th>Комментарий</th>
              </tr>
            </thead>
            <tbody>
              {rest.map((a) => (
                <tr key={a.id}>
                  <td className={s.nowrap}>
                    {formatDate(a.start)}, {hhmm(a.start)}
                  </td>
                  <td>{doctors.find((d) => d.id === a.doctorId)?.shortName ?? '—'}</td>
                  <td>
                    <StatusBadge status={a.status} />
                  </td>
                  <td>{a.cancelReason ? [a.cancelReason, a.cancelledBy].filter(Boolean).join(' · ') : '—'}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {cancelling && <CancelVisitModal visit={cancelling} onClose={() => setCancelling(null)} />}
    </div>
  );
}
