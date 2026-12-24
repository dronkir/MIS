import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import { CANCEL_REASONS, type AppointmentView } from '../../data/contract';
import { useDirectory, useOperationalMutation, usePatientSummary } from '../../data/queries';
import { canChangeConfirmation, canTransition, MOVABLE_STATUSES } from '../../domain/appointment';
import { formatKop } from '../../domain/money';
import { ageOn, formatDate, hhmm } from '../../domain/time';
import type { Employee } from '../../domain/types';
import { Badge, Button, Callout, Card, DoctorName, experienceText, LinkButton, MarkerChips, SelectField, useToast } from '../../ui';
import { PaymentBadge, StatusBadge } from '../shared/AppointmentBadges';
import s from './schedule.module.css';
import { HealthBanner } from '../shared/HealthBanner';

const CONFIRMED = 'Запись подтверждена.';
type VisitAction = 'booked' | 'confirmed' | 'arrived' | 'no_show' | 'cancelled';

export function VisitAside({ appt, roomName, doctor }: { appt: AppointmentView; roomName: string; doctor: Employee | undefined }) {
  const markerDefs = useDirectory().data?.markers ?? [];
  const { can, today, now, user } = useSession();
  const ownVisit = !!user.doctorId && user.doctorId === appt.doctorId;
  const navigate = useNavigate();
  const toast = useToast();
  const summary = usePatientSummary(appt.patientId);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState(CANCEL_REASONS[0]);

  const setStatus = useOperationalMutation((args: { to: VisitAction; reason?: string }) =>
    api.setStatus(appt.id, args.to, appt.version, args.reason),
  );

  const resolveRequest = useOperationalMutation(() => api.resolveCancelRequest(appt.id, false));

  const run = (to: VisitAction, done: string, r?: string) =>
    setStatus.mutate(
      { to, reason: r },
      {
        onSuccess: () => {
          toast.notify(done);
          setCancelOpen(false);
        },
        onError: toast.fail,
      },
    );

  const debt = summary.data?.debtKop ?? 0;
  const plans = summary.data?.activePlans ?? [];
  const plan = plans.find((x) => x.id === appt.planId);
  const visitStarted = new Date(appt.start) <= new Date(now);
  const confirmable = canChangeConfirmation(appt, now, can);
  const fullCard = can('patient.card.view');
  const canArrive = canTransition(appt.status, 'arrived', can);
  // Первичный пациент или не хватает документов — сначала «Оформление прихода» (К-2).
  const arrivalNeedsForm = appt.firstVisit || !appt.adminDocsReady;
  const isPast = appt.start.slice(0, 10) < today;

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
        {doctor?.bio && <span className={s.rules}>{doctor.bio}</span>}
      </div>
      <Link to={`/patients/${appt.patientId}`} className={s.patientLink}>
        {appt.patientFullName}
      </Link>
      <div>
        {appt.patientPhone} · {ageOn(appt.patientBirthDate, today)} лет
      </div>
      {/* Без права на карточку полосу не показываем совсем: «предупреждений нет» было бы неправдой. */}
      {fullCard && (
        <HealthBanner patientId={appt.patientId} hasAlert={appt.hasMedicalAlert} alerts={summary.data?.patient.medicalAlerts ?? []} note={can('patient.medical.view') ? undefined : 'подробности видит врач'} />
      )}
      <MarkerChips codes={appt.markers.filter((m) => !['medical', 'debt', 'first'].includes(m))} defs={markerDefs} />
      {appt.activeComplaint && (
        <Callout tone="warn" title="Жалоба">
          <span>{appt.activeComplaint.text}</span>
        </Callout>
      )}
      <div className={s.badges}>
        <StatusBadge status={appt.status} />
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
      {appt.cancelReason && (
        <div className={s.visitMeta}>
          Причина отмены: {appt.cancelReason}
          {appt.cancelledBy && ` · отменил(а) ${appt.cancelledBy}`}
        </div>
      )}

      {appt.status === 'completed' && appt.dueKop > 0 && can('payment.create') && (
        <>
          <div>
            К оплате <b>{formatKop(appt.dueKop + debt)}</b>
            {debt > 0 && ` (визит ${formatKop(appt.dueKop)} + долг ${formatKop(debt)})`}
          </div>
          <LinkButton to={`/payment/${appt.id}`} variant="primary" size="lg" block>
            Принять оплату
          </LinkButton>
        </>
      )}

      {canArrive && !isPast &&
        (arrivalNeedsForm ? (
          <LinkButton to={`/arrival/${appt.id}`} variant="primary" size="lg" block>
            Оформить приход
          </LinkButton>
        ) : (
          <Button variant="primary" size="lg" block disabled={setStatus.isPending} onClick={() => run('arrived', 'Отмечено: пришёл. Врач видит пациента в своём списке.')}>
            Пришёл
          </Button>
        ))}

      {/* БА-1: пришёл без документов — администратор должен иметь путь назад к оформлению. */}
      {appt.status === 'arrived' && !appt.adminDocsReady && can('appointment.arrive') && (
        <LinkButton to={`/arrival/${appt.id}`} variant="primary" size="lg" block>
          Дооформить документы
        </LinkButton>
      )}

      {appt.cancelRequestedAt && MOVABLE_STATUSES.includes(appt.status) && (
        <Callout tone="warn" title="Пациент просит отменить визит">
          <span>Запрос пришёл в {hhmm(appt.cancelRequestedAt)}. Позвоните пациенту: отмените визит или отметьте, что он придёт.</span>
        </Callout>
      )}
      {confirmable && (appt.status === 'booked' || appt.cancelRequestedAt) && (
        <Button
          block
          disabled={setStatus.isPending || resolveRequest.isPending}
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
        <Button variant="ghost" block disabled={setStatus.isPending} onClick={() => run('booked', 'Подтверждение снято, визит снова «Записан».')}>
          Снять подтверждение
        </Button>
      )}

      {can('appointment.manage') && MOVABLE_STATUSES.includes(appt.status) && (
        <div className={s.row}>
          <Button onClick={() => navigate(`/booking?reschedule=${appt.id}`)}>Перенести</Button>
          <Button onClick={() => setCancelOpen((v) => !v)} aria-expanded={cancelOpen}>
            Отменить
          </Button>
          {visitStarted && canTransition(appt.status, 'no_show', can) && (
            <Button onClick={() => run('no_show', 'Отмечено: не пришёл.')}>Не пришёл</Button>
          )}
        </div>
      )}

      {cancelOpen && (
        <div className={s.inline}>
          <SelectField label="Причина отмены" value={reason} onChange={(e) => setReason(e.target.value)}>
            {CANCEL_REASONS.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </SelectField>
          <Button variant="danger" disabled={setStatus.isPending} onClick={() => run('cancelled', 'Визит отменён, слот освобождён.', reason)}>
            Отменить визит
          </Button>
        </div>
      )}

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
      {can('appointment.manage') && !can('appointment.arrive') ? (
        <p className={s.rules}>«Пришёл» и «Не пришёл» отмечает администратор в клинике. После отметки «Пришёл» перенести или отменить визит нельзя.</p>
      ) : (
        <p className={s.rules}>
          Администратор ставит «Пришёл» (через оформление прихода у первичных) и «Не пришёл». «В кресле» ставит врач кнопкой «Начать приём», «Завершён» — закрытие приёма.
        </p>
      )}
    </Card>
  );
}
