import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { PatientSummary } from '../../data/contract';
import { useOperationalMutation, usePatientSummary, usePlansOf, useReceiptsOf, useTimeline } from '../../data/queries';
import { docLabel } from '../../domain/consents';
import { formatKop } from '../../domain/money';
import { ageOn, formatDate, formatDayMonth, hhmm } from '../../domain/time';
import type { DocumentKind, TimelineEvent } from '../../domain/types';
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorState,
  LinkButton,
  Loading,
  MedicalBanner,
  numClass,
  Segmented,
  TabPanel,
  Table,
  Tabs,
  useToast,
  type Tone,
} from '../../ui';
import { StatusBadge } from '../shared/AppointmentBadges';
import s from './patient.module.css';

type Tab = 'history' | 'data' | 'docs' | 'plans' | 'payments';
type Filter = 'all' | TimelineEvent['type'];

const TYPE_LABEL: Record<TimelineEvent['type'], string> = { visit: 'Визит', payment: 'Оплата', plan: 'План', document: 'Документ' };
const TYPE_TONE: Record<TimelineEvent['type'], Tone> = { visit: 'info', payment: 'ok', plan: 'purple', document: 'neutral' };

export function PatientCardPage() {
  const { patientId = '' } = useParams();
  const summary = usePatientSummary(patientId);
  const { can, today } = useSession();
  const [tab, setTab] = useState<Tab>('history');

  if (summary.isLoading) return <Loading />;
  if (summary.error || !summary.data) return <ErrorState error={summary.error} />;
  const { patient, debtKop, advanceKop } = summary.data;

  return (
    <>
      <nav aria-label="Навигация" className={s.crumbs}>
        <Link to="/patients">‹ Пациенты</Link>
      </nav>
      <MedicalBanner
        hasAlert={summary.data.hasMedicalAlert}
        alerts={patient.medicalAlerts}
        note={can('patient.medical.view') ? undefined : 'Текст видят врач и ассистент. Администратор видит только сам факт.'}
      />
      <header className={s.header}>
        <div className={s.who}>
          <h1>
            {patient.lastName} {patient.firstName} {patient.middleName}
          </h1>
          <div className={s.muted}>
            {patient.sex || 'пол не указан'} · {formatDate(patient.birthDate)} ({ageOn(patient.birthDate, today)} лет) · {patient.phone} · Карта № {patient.cardNo}
          </div>
          <div className={s.muted}>
            Источник: {patient.source || '—'} · Пациент с {formatDate(patient.createdAt)} · Напоминания:{' '}
            {patient.reminderChannel ? (patient.reminderChannel === 'telegram' ? 'Telegram' : 'SMS') : 'нет согласия'}
          </div>
        </div>
        <div className={s.balance}>
          <div>
            <span className={s.muted}>Долг</span>
            <b className={debtKop > 0 ? s.debt : undefined}>{formatKop(debtKop)}</b>
          </div>
          <div>
            <span className={s.muted}>Аванс</span>
            <b>{formatKop(advanceKop)}</b>
          </div>
        </div>
        <div className={s.actions}>
          {can('appointment.create') && (
            <LinkButton to={`/booking?patient=${patient.id}`} variant="primary">
              Записать
            </LinkButton>
          )}
          <Button onClick={() => window.print()}>Печать</Button>
        </div>
      </header>

      <Tabs
        label="Разделы карточки"
        idPrefix="card"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'history', label: 'История' },
          { value: 'data', label: 'Данные' },
          { value: 'docs', label: 'Документы' },
          { value: 'plans', label: 'Планы' },
          { value: 'payments', label: 'Оплаты' },
        ]}
      />
      <div className={s.layout}>
        <TabPanel idPrefix="card" value={tab}>
          {tab === 'history' && <History patientId={patient.id} />}
          {tab === 'data' && <PatientData summary={summary.data} />}
          {tab === 'docs' && <Documents summary={summary.data} />}
          {tab === 'plans' && <Plans patientId={patient.id} />}
          {tab === 'payments' && <Payments patientId={patient.id} />}
        </TabPanel>
        <aside className={s.aside}>
          <Card>
            <h2>Ближайшие визиты</h2>
            {summary.data.upcoming.length === 0 && <span className={s.muted}>Нет.</span>}
            {summary.data.upcoming.map((a) => (
              <div key={a.id} className={s.upcoming}>
                <span>
                  {formatDayMonth(a.start)}, {hhmm(a.start)} · {a.title}
                </span>
                <StatusBadge status={a.status} />
              </div>
            ))}
          </Card>
          {summary.data.activePlan && (
            <Card>
              <h2>Активный план лечения</h2>
              <span>
                № {summary.data.activePlan.number} · выполнено {summary.data.activePlan.doneCount} из {summary.data.activePlan.itemCount}
              </span>
              <span className={s.muted}>
                Итого {formatKop(summary.data.activePlan.totalKop)} · оплачено {formatKop(summary.data.activePlan.paidKop)}
              </span>
              <Link to={`/plans/${summary.data.activePlan.id}`}>Открыть план</Link>
            </Card>
          )}
          <p className={s.muted}>Каждое открытие карточки пишется в журнал действий (АДМ-03).</p>
        </aside>
      </div>
    </>
  );
}

function History({ patientId }: { patientId: string }) {
  const [filter, setFilter] = useState<Filter>('all');
  const tl = useTimeline(patientId);
  if (tl.isLoading) return <Loading />;
  if (tl.error) return <ErrorState error={tl.error} />;
  const rows = (tl.data ?? []).filter((e) => filter === 'all' || e.type === filter);
  return (
    <div className={s.stack}>
      <Segmented
        legend="Показать"
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'all', label: 'Всё' },
          { value: 'visit', label: 'Визиты' },
          { value: 'payment', label: 'Оплаты' },
          { value: 'plan', label: 'Планы' },
          { value: 'document', label: 'Документы' },
        ]}
      />
      {rows.length === 0 ? (
        <Empty>Событий нет.</Empty>
      ) : (
        <Table caption="История пациента">
          <thead>
            <tr>
              <th>Дата</th>
              <th>Тип</th>
              <th>Что</th>
              <th>Сотрудник</th>
              <th className={numClass}>Сумма</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => (
              <tr key={e.id}>
                <td>{formatDate(e.at)}</td>
                <td>
                  <Badge tone={TYPE_TONE[e.type]}>{TYPE_LABEL[e.type]}</Badge>
                </td>
                <td className={e.muted ? s.mutedRow : undefined}>{e.text}</td>
                <td>{e.who}</td>
                <td className={numClass}>{e.amountKop !== undefined ? formatKop(e.amountKop) : ''}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}

function PatientData({ summary }: { summary: PatientSummary }) {
  const p = summary.patient;
  const rows: [string, string | undefined][] = [
    ['Паспорт', p.passport],
    ['Кем и когда выдан', p.passportIssued],
    ['Адрес регистрации', p.address],
    ['E-mail', p.email],
    ['ИНН', p.inn],
    ['Законный представитель', p.representative ? `${p.representative.fullName}, ${p.representative.document}` : undefined],
  ];
  return (
    <Card>
      <dl className={s.dl}>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v || '—'}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function Documents({ summary }: { summary: PatientSummary }) {
  const { can } = useSession();
  const toast = useToast();
  const p = summary.patient;
  const kinds: DocumentKind[] = ['contract', 'pd_consent', 'reminders_consent', 'health_form'];
  const all = [...kinds, ...p.documents.map((d) => d.kind).filter((k) => !kinds.includes(k))];
  const mark = useOperationalMutation((a: { kind: DocumentKind }) => api.markDocument(p.id, a.kind, 'scan'));
  return (
    <Table caption="Согласия и документы">
      <thead>
        <tr>
          <th>Документ</th>
          <th>Статус</th>
          <th>Скан</th>
        </tr>
      </thead>
      <tbody>
        {all.map((k) => {
          const d = p.documents.find((x) => x.kind === k);
          return (
            <tr key={k}>
              <td>{docLabel(k)}</td>
              <td>{d?.signedAt ? <Badge tone="ok">Подписан {formatDate(d.signedAt)}{d.signedBy ? ` · ${d.signedBy}` : ''}</Badge> : <Badge tone="danger">Нет</Badge>}</td>
              <td>
                {d?.signedAt && !d.scanAttached && can('patient.edit') ? (
                  <Button variant="ghost" onClick={() => mark.mutate({ kind: k }, { onError: toast.fail })}>
                    Приложить скан
                  </Button>
                ) : d?.scanAttached ? (
                  'Есть'
                ) : (
                  '—'
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

function Plans({ patientId }: { patientId: string }) {
  const plans = usePlansOf(patientId);
  if (plans.isLoading) return <Loading />;
  if (!plans.data?.length) return <Empty>Планов лечения нет.</Empty>;
  return (
    <Table caption="Планы лечения">
      <thead>
        <tr>
          <th>План</th>
          <th>Создан</th>
          <th>Статус</th>
          <th className={numClass}>Сумма</th>
        </tr>
      </thead>
      <tbody>
        {plans.data.map((p) => (
          <tr key={p.id}>
            <td>
              <Link to={`/plans/${p.id}`}>№ {p.number}</Link>
            </td>
            <td>{formatDate(p.createdAt)}</td>
            <td>{{ draft: 'Черновик', agreed: 'Согласован', in_progress: 'В работе', completed: 'Завершён', cancelled: 'Отменён' }[p.status]}</td>
            <td className={numClass}>{formatKop(p.items.reduce((n, i) => n + i.priceKop, 0))}</td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function Payments({ patientId }: { patientId: string }) {
  const receipts = useReceiptsOf(patientId);
  if (receipts.isLoading) return <Loading />;
  if (!receipts.data?.length) return <Empty>Чеков нет.</Empty>;
  return (
    <Table caption="Чеки пациента">
      <thead>
        <tr>
          <th>Дата</th>
          <th>Чек</th>
          <th>Позиции</th>
          <th className={numClass}>Оплачено</th>
        </tr>
      </thead>
      <tbody>
        {receipts.data.map((r) => (
          <tr key={r.id}>
            <td>{formatDate(r.createdAt)}</td>
            <td>№ {r.number}</td>
            <td>
              {r.lines.map((l, i) => (
                <div key={i}>
                  {l.name} · «{l.attribute}»
                </div>
              ))}
            </td>
            <td className={numClass}>{formatKop(r.tenders.reduce((n, t) => n + t.amountKop, 0))}</td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
