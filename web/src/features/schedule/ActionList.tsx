import { useState } from 'react';
import { Link } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { AppointmentView } from '../../data/contract';
import { canChangeConfirmation } from '../../domain/appointment';
import { useCancelRequests, useOperationalMutation, useRecalls } from '../../data/queries';
import { telHref } from '../../domain/masks';
import { clinicParts, durationMin, formatDayMonth, hhmm } from '../../domain/time';
import { Button, Card, useToast } from '../../ui';
import { CancelVisitModal } from '../shared/CancelVisitModal';
import s from './schedule.module.css';

/** Обзванивают по порядку, поэтому показываем ближайших, а остальных — числом. */
const UNCONFIRMED_SHOWN = 3;

/** С сайта просят и ночью, и за месяц: минутами такое ожидание не читается. */
const waiting = (min: number) => (min < 60 ? `${Math.max(0, min)} мин` : min < 48 * 60 ? `${Math.floor(min / 60)} ч` : `${Math.floor(min / 1440)} дн.`);

/** «Требует действия»: запросы на отмену, первичные пациенты, неподтверждённые визиты, задачи «позвонить». */
export function ActionList({ appointments, roomName }: { appointments: AppointmentView[]; roomName: (id: string) => string }) {
  const { can, now, today } = useSession();
  const toast = useToast();
  const recalls = useRecalls(can('appointment.manage'));
  const requested = useCancelRequests(can('appointment.manage')).data ?? [];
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

  // Просьбы открытого дня и всех следующих: пациент отвечает накануне, а администратор смотрит сегодняшний журнал.
  const ofDay = appointments.filter((a) => a.cancelRequestedAt && ['booked', 'confirmed'].includes(a.status));
  const cancelRequests = [...ofDay, ...requested.filter((a) => !ofDay.some((x) => x.id === a.id))];
  const when = (at: string) => (clinicParts(at).date === today ? hhmm(at) : `${formatDayMonth(at)}, ${hhmm(at)}`);
  // Приход оформляют в клинике. Оператору КЦ первичный пациент важен, только если не подтвердил визит.
  const canArrive = can('appointment.arrive');
  const firstVisits = appointments.filter((a) => canArrive && a.firstVisit && ['booked', 'confirmed'].includes(a.status));
  const unconfirmed = appointments.filter((a) => a.status === 'booked' && !a.cancelRequestedAt && !(canArrive && a.firstVisit) && new Date(a.start) > new Date(now)).sort((a, b) => a.start.localeCompare(b.start));
  // Пациент пришёл, а приём не начать: врач ждёт, пока не оформлены документы.
  const doctorWaits = appointments.filter((a) => canArrive && a.status === 'arrived' && !a.adminDocsReady && clinicParts(a.start).date === today);
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? unconfirmed : unconfirmed.slice(0, UNCONFIRMED_SHOWN);
  const empty = doctorWaits.length + cancelRequests.length + firstVisits.length + unconfirmed.length + (recalls.data?.length ?? 0) === 0;

  return (
    <Card aria-labelledby="todo-title">
      <h2 id="todo-title">Требует действия</h2>
      {cancelling && <CancelVisitModal visit={cancelling} initialReason="Просьба пациента" onClose={() => setCancelling(null)} />}
      {empty && <p className={s.todoWhat}>Ничего срочного.</p>}

      {doctorWaits.map((a) => (
        <Link key={a.id} to={`/arrival/${a.id}`} className={`${s.todo} ${s.todoLink}`}>
          <span className={`${s.todoKind} ${s.kindDanger}`}>Врач ждёт: нет договора или согласия</span>
          <span className={s.todoWho}>
            {a.patientShortName}, {hhmm(a.start)}, {roomName(a.roomId).toLowerCase()}
          </span>
          <span className={s.todoCta}>Дооформить документы ›</span>
        </Link>
      ))}

      {cancelRequests.map((a) => (
        <div key={a.id} className={s.todo}>
          <span className={`${s.todoKind} ${s.kindWarn}`}>Запрос на отмену · ждёт {waiting(durationMin(a.cancelRequestedAt!, now))}</span>
          <span className={s.todoWho}>
            {a.patientShortName}, {when(a.start)}, {roomName(a.roomId).toLowerCase()}
          </span>
          <span className={s.todoWhat}>Пациент попросил отменить: {when(a.cancelRequestedAt!)}. Слот занят, пока вы не отмените визит. Позвоните пациенту.</span>
          {can('appointment.manage') && (
            <div className={s.todoActions}>
              <Button variant="danger" onClick={() => setCancelling(a)}>
                Отменить визит
              </Button>
              <Button disabled={resolve.isPending} onClick={() => resolve.mutate(a.id, { onSuccess: () => toast.notify(`${a.patientShortName} придёт: запись подтверждена.`), onError: toast.fail })}>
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
            {a.status === 'booked' && can('patient.contacts.view') && <span className={s.todoWhat}>{a.patientPhone}</span>}
            <span className={s.todoCta}>Оформить приход: данные и документы ›</span>
          </Link>
          {confirmButton(a)}
        </div>
      ))}

      {shown.map((a) => (
        <div key={a.id} className={s.todo}>
          <span className={`${s.todoKind} ${s.kindMuted}`}>Не подтвердил</span>
          <span className={s.todoWho}>
            {a.patientShortName}, {hhmm(a.start)}
          </span>
          {can('patient.contacts.view') && <a href={telHref(a.patientPhone)}>{a.patientPhone}</a>}
          <span className={s.todoWhat}>
            {/* На дальние даты напоминание могло ещё не уйти. */}
            {clinicParts(a.start).date === today ? 'Ответа на напоминание нет.' : 'Визит пока не подтверждён.'} Позвоните, чтобы не держать слот впустую.
          </span>
          {confirmButton(a)}
        </div>
      ))}
      {unconfirmed.length > UNCONFIRMED_SHOWN && (
        <Button variant="ghost" onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Свернуть' : `Показать всех, кто не подтвердил: ещё ${unconfirmed.length - UNCONFIRMED_SHOWN}`}
        </Button>
      )}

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
