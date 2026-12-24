import { useState } from 'react';
import { Link } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { AppointmentView } from '../../data/contract';
import { canChangeConfirmation } from '../../domain/appointment';
import { useOperationalMutation, useRecalls } from '../../data/queries';
import { clinicParts, durationMin, hhmm } from '../../domain/time';
import { Button, Card, useToast } from '../../ui';
import { CancelVisitModal } from '../shared/CancelVisitModal';
import s from './schedule.module.css';

/** Обзванивают по порядку, поэтому показываем ближайших, а остальных — числом. */
const UNCONFIRMED_SHOWN = 3;

/** «Требует действия»: запросы на отмену, первичные пациенты, неподтверждённые визиты, задачи «позвонить». */
export function ActionList({ appointments, roomName }: { appointments: AppointmentView[]; roomName: (id: string) => string }) {
  const { can, now, today } = useSession();
  const toast = useToast();
  const recalls = useRecalls();
  const [cancelling, setCancelling] = useState<AppointmentView | null>(null);
  const resolve = useOperationalMutation((id: string) => api.resolveCancelRequest(id, false));

  const confirm = useOperationalMutation((a: AppointmentView) => api.setStatus(a.id, 'confirmed', a.version));
  const confirmButton = (a: AppointmentView) =>
    a.status === 'booked' &&
    !a.cancelRequestedAt &&
    canChangeConfirmation(a, now, can) && (
      <div className={s.todoActions}>
        <Button
          disabled={confirm.isPending}
          aria-label={`Подтвердил: ${a.patientShortName}, ${hhmm(a.start)}`}
          onClick={() => confirm.mutate(a, { onSuccess: () => toast.notify(`Запись подтверждена: ${a.patientShortName}, ${hhmm(a.start)}.`), onError: toast.fail })}
        >
          Подтвердил
        </Button>
      </div>
    );

  const cancelRequests = appointments.filter((a) => a.cancelRequestedAt && ['booked', 'confirmed'].includes(a.status));
  // Приход оформляет администратор. Оператору КЦ первичный пациент важен, только если не подтвердил визит.
  const canArrive = can('appointment.arrive');
  const firstVisits = appointments.filter((a) => canArrive && a.firstVisit && ['booked', 'confirmed'].includes(a.status));
  const unconfirmed = appointments.filter((a) => a.status === 'booked' && !a.cancelRequestedAt && !(canArrive && a.firstVisit) && new Date(a.start) > new Date(now)).sort((a, b) => a.start.localeCompare(b.start));
  const empty = cancelRequests.length + firstVisits.length + unconfirmed.length + (recalls.data?.length ?? 0) === 0;

  return (
    <Card aria-labelledby="todo-title">
      <h2 id="todo-title">Требует действия</h2>
      {cancelling && <CancelVisitModal visit={cancelling} initialReason="Просьба пациента" onClose={() => setCancelling(null)} />}
      {empty && <p className={s.todoWhat}>Ничего срочного.</p>}

      {cancelRequests.map((a) => (
        <div key={a.id} className={s.todo}>
          <span className={`${s.todoKind} ${s.kindWarn}`}>Запрос на отмену · ждёт {durationMin(a.cancelRequestedAt!, now)} мин</span>
          <span className={s.todoWho}>
            {a.patientShortName}, {hhmm(a.start)}, {roomName(a.roomId).toLowerCase()}
          </span>
          <span className={s.todoWhat}>Пациент ответил «Отменить» в {hhmm(a.cancelRequestedAt!)}. Слот занят, пока вы не отмените визит. Позвоните пациенту.</span>
          {can('appointment.manage') && (
            <div className={s.todoActions}>
              <Button variant="danger" onClick={() => setCancelling(a)}>
                Отменить визит
              </Button>
              <Button disabled={resolve.isPending} onClick={() => resolve.mutate(a.id)}>
                Пациент придёт
              </Button>
            </div>
          )}
        </div>
      ))}

      {firstVisits.map((a) => (
        <div key={a.id} className={s.todo}>
          <Link to={`/arrival/${a.id}`} className={s.todoLink}>
            <span className={`${s.todoKind} ${s.kindTeal}`}>Первый визит{a.status === 'booked' && ' · не подтвердил'}</span>
            <span className={s.todoWho}>
              {a.patientShortName}, {hhmm(a.start)}, {roomName(a.roomId).toLowerCase()}
            </span>
            {a.status === 'booked' && <span className={s.todoWhat}>{a.patientPhone}</span>}
            <span className={s.todoCta}>Оформить приход: данные и документы ›</span>
          </Link>
          {confirmButton(a)}
        </div>
      ))}

      {unconfirmed.slice(0, UNCONFIRMED_SHOWN).map((a) => (
        <div key={a.id} className={s.todo}>
          <span className={`${s.todoKind} ${s.kindMuted}`}>Не подтвердил</span>
          <span className={s.todoWho}>
            {a.patientShortName}, {hhmm(a.start)}
          </span>
          <span className={s.todoWhat}>{a.patientPhone}</span>
          <span className={s.todoWhat}>
            {/* На дальние даты напоминание могло ещё не уйти. */}
            {clinicParts(a.start).date === today ? 'Ответа на напоминание нет.' : 'Визит пока не подтверждён.'} Позвоните, чтобы не держать слот впустую.
          </span>
          {confirmButton(a)}
        </div>
      ))}
      {unconfirmed.length > UNCONFIRMED_SHOWN && <p className={s.todoWhat}>Не подтвердили ещё: {unconfirmed.length - UNCONFIRMED_SHOWN}. Они появятся здесь по мере обзвона.</p>}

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
