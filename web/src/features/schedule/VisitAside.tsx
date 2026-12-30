import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { AppointmentView } from '../../data/contract';
import { useOnline } from '../../data/connection';
import { useDirectory, useOperationalMutation, usePatientSummary } from '../../data/queries';
import { canChangeConfirmation, canTransition, canUndoArrival, MOVABLE_STATUSES } from '../../domain/appointment';
import { needsArrivalForm } from '../../domain/arrival';
import { formatKop } from '../../domain/money';
import { ageOn, formatDate, hhmm } from '../../domain/time';
import type { Employee } from '../../domain/types';
import { Badge, Button, Callout, Card, DoctorName, experienceText, LinkButton, MarkerChips, Rules, useToast } from '../../ui';
import { PaymentBadge, StatusBadge } from '../shared/AppointmentBadges';
import { InviteToRoom } from '../shared/InviteToRoom';
import { CancelVisitModal } from '../shared/CancelVisitModal';
import { debtLink } from '../payment/debtLink';
import s from './schedule.module.css';
import { HealthBanner } from '../shared/HealthBanner';

const CONFIRMED = 'Запись подтверждена.';
type VisitAction = 'booked' | 'confirmed' | 'arrived' | 'no_show';

export function VisitAside({ appt, roomName, doctor }: { appt: AppointmentView; roomName: string; doctor: Employee | undefined }) {
  const directory = useDirectory().data;
  const markerDefs = directory?.markers ?? [];
  const { can, today, now, user } = useSession();
  const ownVisit = !!user.doctorId && user.doctorId === appt.doctorId;
  const navigate = useNavigate();
  const toast = useToast();
  const summary = usePatientSummary(appt.patientId);
  const online = useOnline();
  const [cancelOpen, setCancelOpen] = useState(false);

  const setStatus = useOperationalMutation((to: VisitAction) => api.setStatus(appt.id, to, appt.version));

  const resolveRequest = useOperationalMutation(() => api.resolveCancelRequest(appt.id, false));

  const run = (to: VisitAction, done: string) =>
    setStatus.mutate(
      to,
      {
        onSuccess: () => toast.notify(done),
        onError: toast.fail,
      },
    );

  const isPast = appt.start.slice(0, 10) < today;
  const debt = summary.data?.debtKop ?? 0;
  // Переведённое в долг и неоплаченное за прошлые дни уже входит в долг пациента.
  const visitDue = appt.payment === 'unpaid' && !isPast ? appt.dueKop : 0;
  const plans = summary.data?.activePlans ?? [];
  const plan = plans.find((x) => x.id === appt.planId);
  const visitStarted = new Date(appt.start) <= new Date(now);
  const confirmable = canChangeConfirmation(appt, now, can);
  const fullCard = can('patient.card.view');
  const canArrive = canTransition(appt.status, 'arrived', can);
  // Первичный пациент или не хватает документов — сначала «Оформление прихода» (К-2).
  const arrivalNeedsForm = needsArrivalForm(appt);

  return (
    <Card accent aria-label="Выбранный визит">
      <div className={s.visitMeta}>
        {roomName} · {hhmm(appt.start)}–{hhmm(appt.end)}
        {appt.closedAt && ` · приём закрыт ${hhmm(appt.closedAt)}`}
      </div>
      <div className={s.asideDoctor}>
        <span className={s.visitMeta}>Врач</span>
        <DoctorName doctor={doctor} today={today} />
        {doctor && (
          <span className={s.visitMeta}>
            {doctor.specialty}, {experienceText(doctor.practiceSince, today)}
          </span>
        )}
      </div>
      <Link to={`/patients/${appt.patientId}`} className={s.patientLink}>
        {appt.patientFullName}
      </Link>
      <div>
        {can('patient.contacts.view') && `${appt.patientPhone} · `}
        {ageOn(appt.patientBirthDate, today)} лет
      </div>
      {/* Без права на карточку полосу не показываем совсем: «предупреждений нет» было бы неправдой. */}
      {fullCard && (
        <HealthBanner patientId={appt.patientId} hasAlert={appt.hasMedicalAlert} alerts={summary.data?.patient.medicalAlerts ?? []} note={can('patient.medical.view') ? undefined : 'подробности видит врач'} />
      )}
      {/* Повторный пациент приходит без оформления, и присланное им никто бы не сверил. */}
      {summary.data?.submission && can('patient.edit') && !arrivalNeedsForm && (
        <Callout tone="info" title="Пациент обновил свои данные">
          <span>
            Сверьте их с паспортом: <Link to={`/patients/${appt.patientId}?tab=data`}>открыть карточку</Link>
          </span>
        </Callout>
      )}
      <MarkerChips codes={appt.markers.filter((m) => !['medical', 'debt', 'first'].includes(m))} defs={markerDefs} />
      {appt.activeComplaint && (
        <Callout tone="warn" title="Жалоба">
          <span>{appt.activeComplaint.text}</span>
        </Callout>
      )}
      <div className={s.badges}>
        <StatusBadge status={appt.status} />
        {appt.postponedAt && <Badge tone="warn">Приём отложен</Badge>}
        <PaymentBadge status={appt.status} payment={appt.payment} />
        {appt.firstVisit && <Badge tone="teal">Первый визит</Badge>}
        {debt > 0 && <Badge tone="warn">Долг {formatKop(debt)}</Badge>}
        {(summary.data?.advanceKop ?? 0) > 0 && <Badge tone="teal">Аванс {formatKop(summary.data!.advanceKop)}</Badge>}
        {plan ? (
          <Badge tone="info">
            План № {plan.number} «{plan.title}»: {plan.doneCount} из {plan.itemCount}
          </Badge>
        ) : (
          plans.length > 0 && <Badge tone="info">Незавершённых лечений: {plans.length}</Badge>
        )}
      </div>
      <div>{appt.title}</div>
      {appt.createdBy && <div className={s.visitMeta}>Записал(а): {appt.createdBy}</div>}
      {appt.arrivedVia === 'kiosk' && appt.arrivedAt && <div className={s.visitMeta}>Отметился(ась) в киоске в {hhmm(appt.arrivedAt)}</div>}
      {appt.cancelReason && (
        <div className={s.visitMeta}>
          Причина отмены: {appt.cancelReason}
          {appt.cancelledBy && ` · отменил(а) ${appt.cancelledBy}`}
        </div>
      )}

      {appt.status === 'completed' && visitDue > 0 && can('payment.create') && (
        <>
          <div>
            К оплате <b>{formatKop(visitDue)}</b>
          </div>
          <LinkButton to={`/payment/${appt.id}`} variant="primary" size="lg" block>
            Принять оплату
          </LinkButton>
        </>
      )}
      {debt > 0 && can('payment.create') && (
        <LinkButton to={debtLink(appt.patientId)} block>
          Принять долг {formatKop(debt)}
        </LinkButton>
      )}

      {canArrive && !isPast &&
        (arrivalNeedsForm ? (
          <LinkButton to={`/arrival/${appt.id}`} variant="primary" size="lg" block>
            Оформить приход
          </LinkButton>
        ) : (
          <Button variant="primary" size="lg" block disabled={setStatus.isPending || !online} onClick={() => run('arrived', 'Отмечено: пришёл. Врач видит пациента в своём списке.')}>
            Пришёл
          </Button>
        ))}

      {/* БА-1: пришёл без документов — нужен путь назад к оформлению. */}
      {appt.status === 'arrived' && !appt.adminDocsReady && can('appointment.arrive') && (
        <LinkButton to={`/arrival/${appt.id}`} variant="primary" size="lg" block>
          Дооформить документы
        </LinkButton>
      )}

      <InviteToRoom visit={appt} roomName={roomName} />

      {canUndoArrival(appt, today, can) && (
        <Button
          variant="ghost"
          block
          disabled={setStatus.isPending || !online}
          onClick={() => run('booked', `Отметка «${appt.status === 'arrived' ? 'Пришёл' : 'Не пришёл'}» снята.`)}
        >
          {appt.status === 'arrived' ? 'Отметили по ошибке: снять «Пришёл»' : 'Пациент всё-таки пришёл: снять «Не пришёл»'}
        </Button>
      )}

      {appt.cancelRequestedAt && MOVABLE_STATUSES.includes(appt.status) && (
        <Callout tone="warn" title="Пациент просит отменить визит">
          <span>Запрос пришёл в {hhmm(appt.cancelRequestedAt)}. Позвоните пациенту: отмените визит или отметьте, что он придёт.</span>
        </Callout>
      )}
      {confirmable && (appt.status === 'booked' || appt.cancelRequestedAt) && (
        <Button
          block
          disabled={setStatus.isPending || resolveRequest.isPending || !online}
          onClick={() =>
            appt.cancelRequestedAt
              ? resolveRequest.mutate(undefined, { onSuccess: () => toast.notify(CONFIRMED), onError: toast.fail })
              : run('confirmed', CONFIRMED)
          }
        >
          {appt.cancelRequestedAt ? 'Пациент придёт' : 'Подтвердить запись'}
        </Button>
      )}
      {/* Ниже «Пришёл»: иначе строка сдвигает его под курсор, и двойной клик по «Подтвердить» отметит приход. */}
      {appt.confirmedAt && (
        <div className={s.visitMeta}>
          Подтверждён {formatDate(appt.confirmedAt)} в {hhmm(appt.confirmedAt)}: {appt.confirmedBy ? `отметил(а) ${appt.confirmedBy}` : 'ответ пациента на напоминание'}
        </div>
      )}
      {confirmable && appt.status === 'confirmed' && !appt.cancelRequestedAt && (
        <Button variant="ghost" block disabled={setStatus.isPending || !online} onClick={() => run('booked', 'Подтверждение снято, визит снова «Записан».')}>
          Снять подтверждение
        </Button>
      )}

      {can('appointment.manage') && MOVABLE_STATUSES.includes(appt.status) && (
        <div className={s.row}>
          <Button onClick={() => navigate(`/booking?reschedule=${appt.id}`)}>Перенести</Button>
          <Button onClick={() => setCancelOpen(true)}>
            Отменить
          </Button>
          {visitStarted && canTransition(appt.status, 'no_show', can) && (
            <Button disabled={setStatus.isPending || !online} onClick={() => run('no_show', 'Отмечено: не пришёл.')}>Не пришёл</Button>
          )}
        </div>
      )}

      {cancelOpen && <CancelVisitModal visit={appt} initialReason={appt.cancelRequestedAt ? 'Просьба пациента' : ''} onClose={() => setCancelOpen(false)} />}

      {/* Журнал записи у врача: из своего визита — сразу к приёму. */}
      {ownVisit && can('patient.medical.view') && ['in_chair', 'completed'].includes(appt.status) && (
        <LinkButton to={`/visits/${appt.id}`} variant="primary" block>
          {appt.status === 'in_chair' ? 'Продолжить приём' : 'Открыть запись приёма'}
        </LinkButton>
      )}
      {ownVisit && can('doctor.day') && appt.status === 'arrived' && appt.start.slice(0, 10) === today && (
        <LinkButton to="/my-day" variant="primary" block>
          К приёму в «Мои приёмы»
        </LinkButton>
      )}

      {can('appointment.create') && (
        <LinkButton to={`/booking?patient=${appt.patientId}`} block>
          Записать снова
        </LinkButton>
      )}

      {!can('appointment.manage') && <p className={s.rules}>Подтвердить, перенести или отменить визит может администратор или оператор КЦ.</p>}
      <Rules title="Кто ставит статусы">
        {can('appointment.manage') && !can('appointment.arrive')
          ? '«Пришёл» и «Не пришёл» отмечает администратор в клинике. После отметки «Пришёл» перенести или отменить визит нельзя.'
          : 'Администратор ставит «Пришёл» (через оформление прихода у первичных) и «Не пришёл». «В кресле» ставит врач кнопкой «Начать приём», «Завершён» — закрытие приёма.'}
      </Rules>
    </Card>
  );
}
