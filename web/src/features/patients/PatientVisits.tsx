import { useState } from 'react';
import { api } from '../../data/api';
import { CANCEL_REASONS, type AppointmentView } from '../../data/contract';
import { useDirectory, useOperationalMutation, useVisitsOf } from '../../data/queries';
import { MOVABLE_STATUSES } from '../../domain/appointment';
import { formatDate, hhmm } from '../../domain/time';
import { Button, Card, Empty, ErrorState, LinkButton, Loading, Modal, SelectField, Table, useToast } from '../../ui';
import { StatusBadge } from '../shared/AppointmentBadges';
import s from './patient.module.css';

/** Записи пациента для оператора КЦ: найти визит по звонку и сразу перенести или отменить. */
export function PatientVisits({ patientId }: { patientId: string }) {
  const visits = useVisitsOf(patientId);
  const doctors = useDirectory().data?.employees ?? [];
  const [cancelling, setCancelling] = useState<AppointmentView | null>(null);

  if (visits.isLoading) return <Loading />;
  if (visits.error || !visits.data) return <ErrorState error={visits.error} />;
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
      {cancelling && <CancelModal visit={cancelling} onClose={() => setCancelling(null)} />}
    </div>
  );
}

function CancelModal({ visit, onClose }: { visit: AppointmentView; onClose: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const cancel = useOperationalMutation(() => api.setStatus(visit.id, 'cancelled', visit.version, reason));
  return (
    <Modal open title="Отменить визит" onClose={onClose}>
      <p>
        {visit.patientFullName}, {formatDate(visit.start)} в {hhmm(visit.start)}. Слот сразу освободится. Если пациенту просто неудобно время, предложите перенос.
      </p>
      <SelectField label="Причина отмены *" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus>
        <option value="">— выберите —</option>
        {CANCEL_REASONS.map((r) => (
          <option key={r}>{r}</option>
        ))}
      </SelectField>
      <div className={s.actions}>
        <Button
          variant="danger"
          disabled={!reason || cancel.isPending}
          onClick={() =>
            cancel.mutate(undefined, {
              onSuccess: () => {
                toast.notify('Визит отменён, слот освобождён.');
                onClose();
              },
              onError: toast.fail,
            })
          }
        >
          Отменить визит
        </Button>
        <LinkButton to={`/booking?reschedule=${visit.id}`}>Перенести</LinkButton>
        <Button variant="ghost" onClick={onClose}>
          Закрыть
        </Button>
      </div>
    </Modal>
  );
}
