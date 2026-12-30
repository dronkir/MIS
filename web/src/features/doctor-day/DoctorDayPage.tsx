import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useSession } from '../../app/session';
import { fatal } from '../../data/connection';
import { api } from '../../data/api';
import type { AppointmentView, VisitTreatment } from '../../data/contract';
import { useDirectory, useDoctorDay, useOperationalMutation, usePatientSummary } from '../../data/queries';
import { canTransition } from '../../domain/appointment';
import { needsArrivalForm } from '../../domain/arrival';
import { startGate } from '../../domain/consents';
import { clinicParts, formatDay, hhmm } from '../../domain/time';
import type { ConsentKind, DocumentKind } from '../../domain/types';
import { Badge, Button, Callout, Card, Empty, ErrorState, LinkButton, Loading, PageHeader, Rules, TextArea, useToast } from '../../ui';
import { InviteToRoom } from '../shared/InviteToRoom';
import { StatusBadge } from '../shared/AppointmentBadges';
import { defaultPick, toVisitTreatment, TreatmentChoice, type NewTreatmentDraft, type TreatmentPick } from './TreatmentChoice';
import { collectIdsInterventions, useIdsPrint } from '../shared/IdsPrint';
import s from './doctorDay.module.css';
import { HealthBanner } from '../shared/HealthBanner';
import { ToPayQueue } from '../shared/ToPayQueue';

export function DoctorDayPage() {
  const { user, today, can } = useSession();
  const doctorId = user.doctorId ?? '';
  const day = useDoctorDay(doctorId, today);
  const dir = useDirectory();
  const [selectedId, setSelectedId] = useState<string>();

  if (day.isLoading || dir.isLoading) return <Loading what="Загружаю приёмы" />;
  if (fatal(day.error) || !day.data || !dir.data) return <ErrorState error={day.error ?? dir.error} />;

  const visits = day.data;
  const postponed = visits.filter((v) => v.postponedAt);
  const selected = visits.find((v) => v.id === selectedId) ?? visits.find((v) => v.status === 'arrived') ?? visits.find((v) => v.status === 'in_chair');
  const doctor = dir.data.employees.find((e) => e.id === doctorId);

  return (
    <>
      <PageHeader title={`Мои приёмы: ${formatDay(today).toLowerCase()}`} meta={<span className={s.muted}>{doctor?.shortName}</span>}
        actions={
          can('schedule.view') && (
            <LinkButton to="/schedule?view=week" variant="ghost">
              Журнал записи на неделю ›
            </LinkButton>
          )
        }
      />
      {can('payment.create') && <ToPayQueue cashOnly />}
      {postponed.length > 0 && (
        <Callout tone="warn" title={`Отложено приёмов: ${postponed.length}`}>
          {postponed.map((v) => `${hhmm(v.start)} ${v.patientShortName}`).join(', ')}. Закройте их до конца дня: пока приём открыт, оплата и статистика по нему не считаются.
        </Callout>
      )}
      <div className={s.layout}>
        <section aria-label="Список приёмов" className={s.list}>
          {visits.length === 0 && <Empty>Сегодня приёмов нет.</Empty>}
          {visits.map((v) => {
            const blocked = v.status === 'arrived' && (!v.adminDocsReady || v.missingIds.length > 0);
            return (
              <button
                key={v.id}
                type="button"
                className={`${s.item} ${blocked ? s.itemBlocked : ''} ${selected?.id === v.id ? s.itemSelected : ''}`}
                aria-pressed={selected?.id === v.id}
                onClick={() => setSelectedId(v.id)}
              >
                <span className={s.time}>
                  {hhmm(v.start)}–{hhmm(v.end)}
                </span>
                <span className={s.who}>
                  <b>{v.patientShortName}</b>
                  <span className={s.muted}>{v.title}</span>
                </span>
                <span className={s.badges}>
                  {v.postponedAt ? <Badge tone="warn">Отложен</Badge> : <StatusBadge status={v.status} />}
                  {v.cancelRequestedAt && <Badge tone="warn">Запрос на отмену</Badge>}
                  {v.hasMedicalAlert && <Badge tone="danger">Медпредупреждение</Badge>}
                </span>
                <span className={s.docs}>
                  {!v.adminDocsReady ? (
                    <Badge tone="danger">Нет договора или ПДн</Badge>
                  ) : v.missingIds.length > 0 ? (
                    <Badge tone="warn">Нужно ИДС</Badge>
                  ) : (
                    <span className={s.muted}>Документы в порядке</span>
                  )}
                </span>
              </button>
            );
          })}
        </section>
        <aside className={s.aside}>{selected ? <VisitPanel key={selected.id} visit={selected} /> : <GateRules />}</aside>
      </div>
    </>
  );
}

function VisitPanel({ visit }: { visit: AppointmentView }) {
  const { can, user } = useSession();
  const idsPrint = useIdsPrint();
  const navigate = useNavigate();
  const toast = useToast();
  const dir = useDirectory();
  const summary = usePatientSummary(visit.patientId);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState('');
  const [picked, setPicked] = useState<TreatmentPick | null>(null);
  const [draft, setDraft] = useState<NewTreatmentDraft>({ title: visit.title.replace(/\s*·\s*первый визит/i, '') });
  const [titleError, setTitleError] = useState('');

  const sign = useOperationalMutation((kind: DocumentKind) => api.markDocument(visit.patientId, kind, 'sign'));
  const arrive = useOperationalMutation(() => api.setStatus(visit.id, 'arrived', visit.version));
  const start = useOperationalMutation(({ treatment, emergency }: { treatment: VisitTreatment; emergency?: string }) => api.startVisit(visit.id, treatment, emergency));

  const resume = useOperationalMutation(() => api.resumeVisit(visit.id));

  if (!summary.data || !dir.data) return <Loading />;
  const plans = summary.data.activePlans;
  // null — врач ещё не трогал выбор: показываем предложенный по правилам ПЛН-05.
  const pick = picked === null ? defaultPick(plans, visit.planId, visit.doctorId) : picked;
  const chosen = pick?.kind === 'plan' ? plans.find((x) => x.id === pick.planId) : undefined;
  const patient = summary.data.patient;
  const gate = startGate(patient, dir.data.services.filter((x) => visit.serviceIds.includes(x.id)), visit.firstVisit);
  const services = dir.data.services;
  const clinicAddress = dir.data.clinicAddress;
  const doctorName = dir.data.employees.find((e) => e.id === visit.doctorId)?.fullName ?? user.name;
  const printIds = (kind: ConsentKind) =>
    idsPrint.print({
      kind,
      patient,
      doctorName,
      date: clinicParts(visit.start).date,
      clinicAddress,
      interventions: collectIdsInterventions(
        kind,
        visit.serviceIds.map((id) => ({ serviceId: id, name: services.find((x) => x.id === id)?.name ?? '' })),
        services,
      ),
    });
  const blocked = gate.some((g) => !g.ok);
  const papersMissing = gate.filter((g) => !g.ok && g.owner === 'arrival');
  const canArrive = canTransition(visit.status, 'arrived', can);
  const arrivalPath = `/arrival/${visit.id}`;

  const go = (emergency?: string) => {
    let treatment = toVisitTreatment(pick, draft);
    // Экстренный приём без выбора — новое лечение «Экстренная помощь», план по итогам.
    if (!treatment && emergency) treatment = { kind: 'new', title: 'Экстренная помощь' };
    if (!treatment) {
      toast.notify('Выберите лечение: продолжить один из планов или начать новое.');
      return;
    }
    if (treatment.kind === 'new' && treatment.title.trim().length < 3) {
      setTitleError('Назовите лечение: например, «Лечение 36».');
      return;
    }
    start.mutate(
      { treatment, emergency },
      {
        onSuccess: (r) => navigate(r.next === 'plan' ? `/plans/${r.planId}?visit=${visit.id}` : `/visits/${visit.id}`),
        onError: toast.fail,
      },
    );
  };
  const startLabel = !pick
    ? 'Выберите лечение'
    : pick.kind === 'plan'
      ? `Начать приём по плану № ${chosen?.number ?? ''}`
      : 'Начать: сформировать план лечения';

  return (
    <>
      {idsPrint.portal}
      <Card accent aria-label="Выбранный приём">
        <span className={s.muted}>
          {hhmm(visit.start)} · {visit.title}
          {visit.arrivedAt && ` · пришёл ${hhmm(visit.arrivedAt)}`}
        </span>
        <h2>{visit.patientFullName}</h2>
        <HealthBanner patientId={patient.id} hasAlert={summary.data.hasMedicalAlert} alerts={patient.medicalAlerts} />
        {visit.postponedAt ? <Badge tone="warn">Отложен в {hhmm(visit.postponedAt)}</Badge> : <StatusBadge status={visit.status} />}

        <InviteToRoom visit={visit} roomName={dir.data.rooms.find((r) => r.id === visit.roomId)?.name ?? ''} />
        {visit.status === 'arrived' && (
          <>
            <ul className={s.gate} aria-label="Проверка документов">
              {gate.map((g) => (
                <li key={g.key}>
                  <span>{g.label}</span>
                  {g.ok ? (
                    <Badge tone="ok">Есть</Badge>
                  ) : g.owner === 'doctor' && can('consent.ids.sign') ? (
                    <span className={s.gateActions}>
                      <Button onClick={() => printIds(g.key.slice(4) as ConsentKind)}>Печать ИДС</Button>
                      <Button disabled={sign.isPending} onClick={() => sign.mutate(g.key as DocumentKind, { onError: toast.fail, onSuccess: () => toast.notify('ИДС отмечено как подписанное после разъяснения.') })}>
                        Разъяснил, подписано
                      </Button>
                    </span>
                  ) : (
                    <Badge tone="danger">Нет</Badge>
                  )}
                </li>
              ))}
            </ul>
            {blocked && (
              <Callout tone="danger" title="Начать приём нельзя">
                {papersMissing.length > 0
                  ? `Нет: ${papersMissing.map((g) => g.label.toLowerCase()).join(', ')}. Сверьте паспорт и дайте пациенту подписать документы.`
                  : can('consent.ids.sign')
                    ? 'Разъясните пациенту вмешательство и отметьте подписанное ИДС.'
                    : 'ИДС отмечает врач после разъяснения.'}
              </Callout>
            )}
            {(papersMissing.length > 0 || summary.data.submission) && can('patient.edit') && (
              <LinkButton to={arrivalPath} variant="primary" size="lg" block>
                {papersMissing.length > 0 ? 'Оформить документы' : 'Сверить данные от пациента'}
              </LinkButton>
            )}
            {!blocked && can('appointment.start') && (
              <TreatmentChoice
                plans={plans}
                employees={dir.data.employees}
                visitDoctorId={visit.doctorId}
                linkedPlanId={visit.planId}
                pick={pick}
                onPick={setPicked}
                draft={draft}
                onDraft={(d) => {
                  setDraft(d);
                  setTitleError('');
                }}
                titleError={titleError}
              />
            )}
            {can('appointment.start') ? (
              <Button variant="primary" size="lg" block disabled={blocked || !pick || start.isPending} onClick={() => go()}>
                {blocked ? 'Начать приём' : startLabel}
              </Button>
            ) : (
              <span className={s.muted}>Начинает приём, выбирает лечение и ведёт план только врач. Ассистент оформляет документы и готовит приём.</span>
            )}
            {blocked && can('appointment.start') && (
              <details className={s.emergency}>
                <summary>Экстренная помощь без согласия</summary>
                <p className={s.muted}>
                  Только при угрозе жизни или если пациент не может выразить волю (ч. 9 ст. 20 323-ФЗ). Решение фиксируется в журнале действий, управляющий получает уведомление.
                </p>
                <TextArea label="Причина *" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} error={reasonError} />
                <Button
                  variant="danger"
                  disabled={start.isPending}
                  onClick={() => {
                    if (reason.trim().length < 10) {
                      setReasonError('Опишите причину: не меньше 10 символов.');
                      return;
                    }
                    go(reason);
                  }}
                >
                  Начать экстренный приём
                </Button>
              </details>
            )}
          </>
        )}

        {visit.status === 'in_chair' && (
          visit.postponedAt && can('encounter.edit') ? (
            <Button
              variant="primary"
              size="lg"
              block
              disabled={resume.isPending}
              onClick={() => resume.mutate(undefined, { onSuccess: () => navigate(`/visits/${visit.id}`), onError: toast.fail })}
            >
              Продолжить приём
            </Button>
          ) : (
            <LinkButton to={`/visits/${visit.id}`} variant="primary" size="lg" block>
              {can('encounter.edit') ? 'Продолжить приём' : 'Открыть приём (просмотр)'}
            </LinkButton>
          )
        )}
        {visit.status === 'completed' && (
          <LinkButton to={`/visits/${visit.id}`} size="lg" block>
            Открыть запись приёма
          </LinkButton>
        )}
        {['booked', 'confirmed'].includes(visit.status) && <span className={s.muted}>Пациент ещё не отметился в киоске. Если он уже здесь, отметьте приход сами.</span>}
        {canArrive &&
          (needsArrivalForm(visit) ? (
            <LinkButton to={arrivalPath} size="lg" block>
              Оформить приход
            </LinkButton>
          ) : (
            <Button size="lg" block disabled={arrive.isPending} onClick={() => arrive.mutate(undefined, { onSuccess: () => toast.notify('Отмечено: пришёл.'), onError: toast.fail })}>
              Пришёл
            </Button>
          ))}
        <LinkButton to={`/patients/${visit.patientId}`} variant="ghost">
          Карточка пациента
        </LinkButton>
      </Card>
      <GateRules />
    </>
  );
}

function GateRules() {
  return (
    <Rules title="Что проверяет «Начать приём»">
      <ol className={s.rules}>
        <li>Договор на платные услуги.</li>
        <li>Согласие на обработку ПДн.</li>
        <li>ИДС на первичный осмотр (первый визит, консультация) и на вид вмешательства этого визита. Услуги другого вида без ИДС нельзя добавить в оказанные.</li>
      </ol>
      <b>Лечение</b>
      <span className={s.muted}>
        Приём всегда идёт в рамках плана лечения. Продолжаете начатое — выберите план. Новое лечение — сначала формируете план и смету, затем переходите к приёму. Доступны только ваши планы. Нужна услуга сверх плана: откройте план из приёма, добавьте её и получите подпись пациента. План подписывается целиком; не подписал — приём без лечения, только консультация.
      </span>
      <span className={s.muted}>«Начать приём» ставит статус «В кресле». Нажать может только врач.</span>
    </Rules>
  );
}
