import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { AppointmentView } from '../../data/contract';
import { useDirectory, useDoctorDay, useOperationalMutation, usePatientSummary } from '../../data/queries';
import { startGate } from '../../domain/consents';
import { clinicParts, formatDay, hhmm } from '../../domain/time';
import type { DocumentKind, IdsKind } from '../../domain/types';
import { Badge, Button, Callout, Card, Empty, ErrorState, LinkButton, Loading, PageHeader, TextArea, useToast } from '../../ui';
import { StatusBadge } from '../shared/AppointmentBadges';
import { collectIdsInterventions, useIdsPrint } from '../shared/IdsPrint';
import s from './doctorDay.module.css';
import { HealthBanner } from '../shared/HealthBanner';

export function DoctorDayPage() {
  const { user, today, can } = useSession();
  const doctorId = user.doctorId ?? '';
  const day = useDoctorDay(doctorId, today);
  const dir = useDirectory();
  const [selectedId, setSelectedId] = useState<string>();

  if (day.isLoading || dir.isLoading) return <Loading what="Загружаю приёмы" />;
  if (day.error || !day.data || !dir.data) return <ErrorState error={day.error ?? dir.error} />;

  const visits = day.data;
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
                  <StatusBadge status={v.status} />
                  {v.cancelRequestedAt && <Badge tone="warn">Запрос на отмену</Badge>}
                  {v.hasMedicalAlert && <Badge tone="danger">Медпредупреждение</Badge>}
                </span>
                <span className={s.docs}>
                  {!v.adminDocsReady ? (
                    <Badge tone="danger">Нет договора или ПДн</Badge>
                  ) : v.missingIds.length > 0 ? (
                    <Badge tone="warn">Нужно ИДС</Badge>
                  ) : (
                    <Badge tone="ok">Документы в порядке</Badge>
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

  const sign = useOperationalMutation((kind: DocumentKind) => api.markDocument(visit.patientId, kind, 'sign'));
  const start = useOperationalMutation((emergency?: string) => api.startVisit(visit.id, emergency));

  if (!summary.data || !dir.data) return <Loading />;
  const patient = summary.data.patient;
  const gate = startGate(patient, dir.data.services.filter((x) => visit.serviceIds.includes(x.id)));
  const services = dir.data.services;
  const clinicAddress = dir.data.clinicAddress;
  const doctorName = dir.data.employees.find((e) => e.id === visit.doctorId)?.fullName ?? user.name;
  const printIds = (kind: IdsKind) =>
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
  const adminMissing = gate.filter((g) => !g.ok && g.owner === 'admin');

  const go = (emergency?: string) =>
    start.mutate(emergency, {
      onSuccess: () => navigate(`/visits/${visit.id}`),
      onError: toast.fail,
    });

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
        <StatusBadge status={visit.status} />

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
                      <Button onClick={() => printIds(g.key.slice(4) as IdsKind)}>Печать ИДС</Button>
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
                {adminMissing.length > 0
                  ? `Нет: ${adminMissing.map((g) => g.label.toLowerCase()).join(', ')}. Их оформляет администратор на приходе.`
                  : can('consent.ids.sign')
                    ? 'Разъясните пациенту вмешательство и отметьте подписанное ИДС.'
                    : 'ИДС отмечает врач после разъяснения.'}
              </Callout>
            )}
            <Button variant="primary" size="lg" block disabled={blocked || start.isPending || !can('appointment.start')} onClick={() => go()}>
              Начать приём
            </Button>
            {adminMissing.length > 0 && (
              <Button block onClick={() => toast.notify('Администратор получил напоминание оформить документы.')}>
                Напомнить администратору
              </Button>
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
          <LinkButton to={`/visits/${visit.id}`} variant="primary" size="lg" block>
            Продолжить приём
          </LinkButton>
        )}
        {visit.status === 'completed' && (
          <LinkButton to={`/visits/${visit.id}`} size="lg" block>
            Открыть запись приёма
          </LinkButton>
        )}
        {['booked', 'confirmed'].includes(visit.status) && <span className={s.muted}>Пациент ещё не отмечен как пришедший.</span>}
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
    <Card>
      <b>Что проверяет «Начать приём»</b>
      <ol className={s.rules}>
        <li>Договор на платные услуги.</li>
        <li>Согласие на обработку ПДн.</li>
        <li>ИДС на вид вмешательства этого визита. Услуги другого вида без ИДС нельзя добавить в оказанные.</li>
      </ol>
      <span className={s.muted}>«Начать приём» ставит статус «В кресле». Нажать может врач или ассистент, администратор этот статус не ставит.</span>
    </Card>
  );
}
