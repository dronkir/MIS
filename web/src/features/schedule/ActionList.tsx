import { Link } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { AppointmentView } from '../../data/contract';
import { useOperationalMutation, useRecalls } from '../../data/queries';
import { durationMin, hhmm } from '../../domain/time';
import { Button, Card } from '../../ui';
import s from './schedule.module.css';

/** «Требует действия»: запросы на отмену, первичные пациенты, неподтверждённые визиты, задачи «позвонить». */
export function ActionList({ appointments, roomName }: { appointments: AppointmentView[]; roomName: (id: string) => string }) {
  const { can, now } = useSession();
  const recalls = useRecalls();
  const resolve = useOperationalMutation((a: { id: string; accept: boolean }) => api.resolveCancelRequest(a.id, a.accept));

  const cancelRequests = appointments.filter((a) => a.cancelRequestedAt && ['booked', 'confirmed'].includes(a.status));
  // Приход оформляет администратор. Оператору КЦ первичный пациент важен, только если не подтвердил визит.
  const canArrive = can('appointment.arrive');
  const firstVisits = appointments.filter((a) => canArrive && a.firstVisit && ['booked', 'confirmed'].includes(a.status));
  const unconfirmed = appointments.filter((a) => a.status === 'booked' && !a.cancelRequestedAt && !(canArrive && a.firstVisit) && new Date(a.start) > new Date(now)).slice(0, 3);
  const empty = cancelRequests.length + firstVisits.length + unconfirmed.length + (recalls.data?.length ?? 0) === 0;

  return (
    <Card aria-labelledby="todo-title">
      <h2 id="todo-title">Требует действия</h2>
      {empty && <p className={s.todoWhat}>Ничего срочного.</p>}

      {cancelRequests.map((a) => (
        <div key={a.id} className={s.todo}>
          <span className={`${s.todoKind} ${s.kindWarn}`}>Запрос на отмену · ждёт {durationMin(a.cancelRequestedAt!, now)} мин</span>
          <span className={s.todoWho}>
            {a.patientShortName}, {hhmm(a.start)}, {roomName(a.roomId).toLowerCase()}
          </span>
          <span className={s.todoWhat}>Пациент ответил «Отменить» в {hhmm(a.cancelRequestedAt!)}. Слот занят, пока вы не подтвердите. Позвоните пациенту.</span>
          {can('appointment.manage') && (
            <div className={s.todoActions}>
              <Button variant="danger" disabled={resolve.isPending} onClick={() => resolve.mutate({ id: a.id, accept: true })}>
                Подтвердить отмену
              </Button>
              <Button disabled={resolve.isPending} onClick={() => resolve.mutate({ id: a.id, accept: false })}>
                Пациент придёт
              </Button>
            </div>
          )}
        </div>
      ))}

      {firstVisits.map((a) => (
        <Link key={a.id} to={`/arrival/${a.id}`} className={`${s.todo} ${s.todoLink}`}>
          <span className={`${s.todoKind} ${s.kindTeal}`}>Первый визит</span>
          <span className={s.todoWho}>
            {a.patientShortName}, {hhmm(a.start)}, {roomName(a.roomId).toLowerCase()}
          </span>
          <span className={s.todoCta}>
            Оформить приход: данные и документы ›
          </span>
        </Link>
      ))}

      {unconfirmed.map((a) => (
        <div key={a.id} className={s.todo}>
          <span className={`${s.todoKind} ${s.kindMuted}`}>Не подтвердил</span>
          <span className={s.todoWho}>
            {a.patientShortName}, {hhmm(a.start)}
          </span>
          <span className={s.todoWhat}>Ответа на напоминание нет. Позвоните, чтобы не держать слот впустую.</span>
        </div>
      ))}

      {(recalls.data ?? []).slice(0, 3).map((r) => (
        <Link key={r.id} to="/recalls" className={`${s.todo} ${s.todoLink}`}>
          <span className={`${s.todoKind} ${s.kindInfo}`}>Позвонить: повторный визит</span>
          <span className={s.todoWho}>{r.patientName}</span>
          <span className={s.todoWhat}>{r.reason}</span>
        </Link>
      ))}
    </Card>
  );
}
