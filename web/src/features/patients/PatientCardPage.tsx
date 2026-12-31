import { type ReactNode, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useSession } from '../../app/session';
import { fatal } from '../../data/connection';
import { api } from '../../data/api';
import type { PatientSummary } from '../../data/contract';
import { useDirectory, useOperationalMutation, usePatientSummary, usePlansOf, useReceiptsOf, useTimeline } from '../../data/queries';
import { ALL_CONSENTS, coveringDoc, docLabel } from '../../domain/consents';
import { canCall, channelName, remindersLabel, remindersState, unreachable } from '../../domain/contacts';
import { formatKop } from '../../domain/money';
import { ageOn, formatDate, formatDayMonth, hhmm } from '../../domain/time';
import type { ConsentKind, DocumentKind, MarkerCode, Receipt, SubmissionField, TimelineEvent } from '../../domain/types';
import {
  Badge,
  Button,
  Callout,
  Card,
  Empty,
  ErrorState,
  LinkButton,
  Loading,
  MarkerChips,
  Modal,
  TextArea,
  TextField,
  numClass,
  Segmented,
  TabPanel,
  Table,
  Tabs,
  useToast,
  type Tone,
} from '../../ui';
import { AdvanceForm } from '../payment/AdvanceForm';
import { DebtForm } from '../payment/DebtForm';
import { RefundForm } from '../payment/RefundForm';
import { SubmissionReview } from '../arrival/SubmissionReview';
import { StatusBadge } from '../shared/AppointmentBadges';
import s from './patient.module.css';
import { HealthBanner } from '../shared/HealthBanner';
import { PatientEditForm } from './PatientEditForm';
import { PatientVisits } from './PatientVisits';
import { PatientWaitlist } from './PatientWaitlist';
import { WaitlistAddForm } from '../waitlist/WaitlistAddForm';
import { PlanExpander } from '../plan/PlanItems';
import { collectIdsInterventions, useIdsPrint } from '../shared/IdsPrint';

type Tab = 'visits' | 'waitlist' | 'history' | 'data' | 'docs' | 'plans' | 'payments';
const TABS: Tab[] = ['visits', 'waitlist', 'history', 'data', 'docs', 'plans', 'payments'];
type Filter = 'all' | TimelineEvent['type'];

const TYPE_LABEL: Record<TimelineEvent['type'], string> = { visit: 'Визит', payment: 'Оплата', plan: 'План', document: 'Документ' };
const TYPE_TONE: Record<TimelineEvent['type'], Tone> = { visit: 'info', payment: 'ok', plan: 'purple', document: 'neutral' };

export function PatientCardPage() {
  const { patientId = '' } = useParams();
  const summary = usePatientSummary(patientId);
  const { can, today } = useSession();
  // Оператор КЦ говорит с пациентом по телефону: сначала сверка звонящего и записи. Остальные видят пациента в клинике.
  const byPhone = can('appointment.manage') && !can('appointment.arrive');
  // Врач и ассистент дополняют данные на приходе; карточку правит тот, кто ведёт запись.
  const canEdit = can('patient.edit') && can('appointment.manage');
  const asked = useSearchParams()[0].get('tab');
  const allowed = (t: Tab) => (t === 'visits' ? can('appointment.manage') : t === 'waitlist' ? can('appointment.create') : true);
  const [tab, setTab] = useState<Tab>(TABS.find((t) => t === asked && allowed(t)) ?? (byPhone ? 'visits' : 'history'));
  const [editing, setEditing] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const markerDefs = useDirectory().data?.markers ?? [];

  if (summary.isLoading) return <Loading />;
  if (fatal(summary.error) || !summary.data) return <ErrorState error={summary.error} />;
  const { patient, debtKop, advanceKop } = summary.data;
  const seesContacts = can('patient.contacts.view');
  const fullCard = can('patient.card.view');

  return (
    <>
      <nav aria-label="Навигация" className={s.crumbs}>
        <Link to="/patients">‹ Пациенты</Link>
      </nav>
      {fullCard && (
        <HealthBanner
          patientId={patient.id}
          hasAlert={summary.data.hasMedicalAlert}
          alerts={patient.medicalAlerts}
          note={can('patient.medical.view') ? undefined : 'Текст видит только врач. Вам виден только сам факт.'}
        />
      )}
      {byPhone && (
        <Callout tone="info" title="Сначала убедитесь, что звонит сам пациент">
          <span>Попросите назвать ФИО и дату рождения и сверьте с карточкой. Другому человеку о записях не сообщайте: сам факт обращения в клинику — врачебная тайна.</span>
        </Callout>
      )}
      <header className={s.header}>
        <div className={s.who}>
          <h1>
            {patient.lastName} {patient.firstName} {patient.middleName}
          </h1>
          <div className={s.muted}>
            {patient.sex || 'пол не указан'} · {formatDate(patient.birthDate)} ({ageOn(patient.birthDate, today)} лет) · {seesContacts && `${patient.phone} · `}Карта № {patient.cardNo}
          </div>
          <div className={s.muted}>
            Источник: {patient.source || '—'} · Пациент с {formatDate(patient.createdAt)} · Напоминания:{' '}
            {remindersLabel(patient)}
          </div>
          {!fullCard && (patient.email || patient.representative) && (
            <div className={s.muted}>
              {[patient.email && `E-mail: ${patient.email}`, patient.representative && `Законный представитель: ${patient.representative.fullName}`].filter(Boolean).join(' · ')}
            </div>
          )}
          <div className={s.headMarkers}>
            <MarkerChips codes={summary.data.markers.filter((m) => m !== 'medical')} defs={markerDefs} />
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
          {can('appointment.create') && <Button onClick={() => setWaiting(true)}>Добавить в лист ожидания</Button>}
          {canEdit && <Button onClick={() => setEditing(true)}>Изменить данные</Button>}
          {fullCard && <Button onClick={() => window.print()}>Печать</Button>}
        </div>
      </header>

      <Modal open={editing} title="Данные пациента" onClose={() => setEditing(false)}>
        <PatientEditForm patient={patient} onClose={() => setEditing(false)} />
      </Modal>

      <Modal open={waiting} title="Добавить в лист ожидания" onClose={() => setWaiting(false)}>
        {waiting && <WaitlistAddForm patientId={patient.id} onDone={() => setWaiting(false)} />}
      </Modal>

      {fullCard && summary.data.submission && tab !== 'data' && (
        <Callout tone="info" title="Пациент прислал новые данные">
          <span>
            Сверьте их с паспортом. <Button onClick={() => setTab('data')}>Проверить</Button>
          </span>
        </Callout>
      )}
      {fullCard && (
        <Tabs
          label="Разделы карточки"
          idPrefix="card"
          value={tab}
          onChange={setTab}
          tabs={[
            ...(can('appointment.manage') ? [{ value: 'visits' as const, label: 'Записи' }] : []),
            ...(can('appointment.create') ? [{ value: 'waitlist' as const, label: 'Лист ожидания' }] : []),
            { value: 'history', label: 'История' },
            { value: 'data', label: 'Данные' },
            { value: 'docs', label: 'Документы' },
            { value: 'plans', label: 'Планы' },
            { value: 'payments', label: 'Оплаты' },
          ]}
        />
      )}
      <div className={s.layout}>
        {fullCard ? (
          <TabPanel idPrefix="card" value={tab}>
            {tab === 'visits' && <PatientVisits patientId={patient.id} />}
            {tab === 'waitlist' && <PatientWaitlist patientId={patient.id} onAdd={() => setWaiting(true)} />}
            {tab === 'history' && <History patientId={patient.id} />}
            {tab === 'data' && <PatientData summary={summary.data} />}
            {tab === 'docs' && <Documents summary={summary.data} />}
            {tab === 'plans' && <Plans patientId={patient.id} />}
            {tab === 'payments' && <Payments patientId={patient.id} advanceKop={advanceKop} debtKop={debtKop} />}
          </TabPanel>
        ) : (
          <PatientVisits patientId={patient.id} />
        )}
        <aside className={s.aside}>
          <Complaints summary={summary.data} />
          <Markers summary={summary.data} />
          {fullCard && (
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
          )}
          {summary.data.activePlans.length > 0 && (
            <Card>
              <h2>{summary.data.activePlans.length > 1 ? `Незавершённые лечения: ${summary.data.activePlans.length}` : 'Незавершённое лечение'}</h2>
              {summary.data.activePlans.map((pl) => (
                <div key={pl.id}>
                  <Link to={`/plans/${pl.id}`}>
                    № {pl.number} · {pl.title}
                  </Link>
                  <span className={s.muted}>
                    {' '}
                    · выполнено {pl.doneCount} из {pl.itemCount} · итого {formatKop(pl.totalKop)}, оплачено {formatKop(pl.paidKop)}
                  </span>
                </div>
              ))}
            </Card>
          )}
          <p className={s.muted}>Каждое открытие карточки пишется в журнал действий.</p>
        </aside>
      </div>
    </>
  );
}

function History({ patientId }: { patientId: string }) {
  const [filter, setFilter] = useState<Filter>('all');
  const tl = useTimeline(patientId);
  if (tl.isLoading) return <Loading />;
  if (tl.error && !tl.data) return <ErrorState error={tl.error} />;
  // ИДС подписывают почти на каждом визите, и они забивали историю. Все они на вкладке «Документы».
  const events = (tl.data ?? []).filter((e) => !(e.type === 'document' && e.text.startsWith('ИДС')));
  const rows = events.filter((e) => filter === 'all' || e.type === filter);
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
  const { can } = useSession();
  const toast = useToast();
  const review = useOperationalMutation((a: { id: string; accept: SubmissionField[]; note?: string }) => api.reviewSubmission(p.id, a.id, a.accept, a.note));
  const sent = summary.submission;
  const rows: [string, string | undefined][] = [
    ['Паспорт', p.passport],
    ['Кем и когда выдан', p.passportIssued],
    ...(can('patient.contacts.view')
      ? ([
          ['Адрес регистрации', p.address],
        ] as [string, string | undefined][])
      : []),
    ['ИНН', p.inn],
    ['Законный представитель', p.representative ? `${p.representative.fullName}, ${p.representative.document}` : undefined],
  ];
  return (
    <div className={s.stack}>
      {sent && can('patient.edit') && (
        <SubmissionReview
          key={sent.id}
          patient={p}
          submission={sent}
          busy={review.isPending}
          onReview={(accept, note) =>
            review.mutate(
              { id: sent.id, accept, note },
              { onSuccess: () => toast.notify(accept.length > 0 ? 'Данные пациента перенесены в карточку.' : 'Данные пациента отклонены.'), onError: toast.fail },
            )
          }
        />
      )}
      {can('patient.contacts.view') && <Channels patient={p} />}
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
    </div>
  );
}

/** Как с пациентом можно связаться: тем же правилам следуют запись, обзвон и напоминания. */
function Channels({ patient: p }: { patient: PatientSummary['patient'] }) {
  const state = remindersState(p);
  const signed = coveringDoc(p, 'reminders_consent')?.signedAt;
  const rows: [string, ReactNode][] = [
    ['Телефон', p.phone || '—'],
    ['Звонки', canCall(p) ? <Badge tone="ok">Можно звонить</Badge> : <Badge tone="warn">Просил не звонить</Badge>],
    [
      'Сообщения',
      state === 'on' ? (
        <Badge tone="ok">{channelName(p.reminderChannel)}</Badge>
      ) : (
        <Badge tone="warn">{state === 'revoked' ? 'Пациент отказался' : 'Согласия нет, не отправляем'}</Badge>
      ),
    ],
    ['Согласие на напоминания', signed ? `подписано ${formatDate(signed)}${state === 'revoked' ? ', отозвано' : ''}` : 'не подписано'],
    ['E-mail', p.email ? `${p.email} (письма система не шлёт)` : '—'],
  ];
  return (
    <Card aria-labelledby="channels">
      <h2 id="channels">Каналы связи</h2>
      {unreachable(p) && (
        <Callout tone="warn" title="С пациентом нельзя связаться">
          <span>Звонить он просил не надо, а согласия на сообщения нет. На ближайшем визите предложите подписать согласие или снимите маркер «Только сообщения».</span>
        </Callout>
      )}
      {state === 'on' && !signed && (
        <Callout tone="warn" title="Сообщения не уйдут">
          <span>Канал включён, но согласие на напоминания не подписано. Отметьте подпись на вкладке «Документы».</span>
        </Callout>
      )}
      <dl className={s.dl}>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function Documents({ summary }: { summary: PatientSummary }) {
  const { can, user, today } = useSession();
  const idsPrint = useIdsPrint();
  const dir = useDirectory().data;
  const plans = usePlansOf(summary.patient.id, can('plan.view')).data ?? [];
  const toast = useToast();
  const p = summary.patient;
  const kinds: DocumentKind[] = ['contract', 'pd_consent', 'reminders_consent', 'health_form'];
  // Показываем все виды ИДС, а не только подписанные: видно, чего не хватает.
  const all: DocumentKind[] = [...kinds, ...ALL_CONSENTS.map((k) => `ids_${k}` as const)];
  const doctor = dir?.employees.find((e) => e.id === user.doctorId);
  const printIds = (kind: ConsentKind) =>
    idsPrint.print({
      kind,
      patient: p,
      doctorName: doctor?.fullName ?? user.name,
      date: today,
      clinicAddress: dir?.clinicAddress ?? '',
      interventions: collectIdsInterventions(kind, plans.filter((x) => x.doctorId === user.doctorId).flatMap((x) => x.items.filter((i) => i.state !== 'done')), dir?.services ?? []),
    });
  const mark = useOperationalMutation((a: { kind: DocumentKind; action?: 'sign' }) => api.markDocument(p.id, a.kind, a.action ?? 'scan'));
  const stop = useOperationalMutation(() => api.stopReminders(p.id));
  return (
    <>
    {idsPrint.portal}
    <Table caption="Согласия и документы">
      <thead>
        <tr>
          <th>Документ</th>
          <th>Статус</th>
          <th>Скан и действия</th>
        </tr>
      </thead>
      <tbody>
        {all.map((k) => {
          const d = coveringDoc(p, k);
          const consent = k.startsWith('ids_') ? (k.slice(4) as ConsentKind) : undefined;
          const covered = d && d.kind !== k;
          const reminders = k === 'reminders_consent' && Boolean(d?.signedAt);
          // НПМ-06: подпись остаётся в истории, но сообщения больше не уходят.
          const revoked = reminders && !p.reminderChannel;
          return (
            <tr key={k}>
              <td>{docLabel(k)}</td>
              <td>{revoked ? <Badge tone="warn">Отозвано пациентом</Badge> : d?.signedAt ? <Badge tone="ok">Подписан {formatDate(d.signedAt)}{d.signedBy ? ` · ${d.signedBy}` : ''}</Badge> : <Badge tone={consent ? 'neutral' : 'danger'}>{consent ? 'Не подписано' : 'Нет'}</Badge>}
                {covered && <span className={s.muted}>по прежнему бланку: терапия с осмотром</span>}</td>
              <td>
                {consent && can('consent.ids.sign') && (
                  <>
                    <Button onClick={() => printIds(consent)}>Печать</Button>{' '}
                    {!d?.signedAt && (
                      <Button disabled={mark.isPending} onClick={() => mark.mutate({ kind: k, action: 'sign' }, { onSuccess: () => toast.notify('ИДС отмечено как подписанное после разъяснения.'), onError: toast.fail })}>
                        Разъяснил, подписано
                      </Button>
                    )}
                  </>
                )}
                {reminders && can('patient.edit') && (
                  <Button
                    variant="ghost"
                    disabled={stop.isPending || mark.isPending}
                    onClick={() =>
                      revoked
                        ? mark.mutate({ kind: k, action: 'sign' }, { onSuccess: () => toast.notify('Согласие подписано заново, напоминания включены.'), onError: toast.fail })
                        : stop.mutate(undefined, { onSuccess: () => toast.notify('Напоминания выключены. Вернуть их можно новой подписью.'), onError: toast.fail })
                    }
                  >
                    {revoked ? 'Подписал заново' : 'Отказался от напоминаний'}
                  </Button>
                )}
                {k !== 'health_form' && d?.signedAt && !d.scanAttached && can('patient.edit') ? (
                  <Button variant="ghost" onClick={() => mark.mutate({ kind: d.kind }, { onError: toast.fail })}>
                    Приложить скан
                  </Button>
                ) : d?.scanAttached ? (
                  consent ? 'Скан есть' : 'Есть'
                ) : (
                  !consent && '—'
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </Table>
    </>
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
              <Link to={`/plans/${p.id}`}>
                № {p.number} · {p.title}
              </Link>
              <PlanExpander planId={p.id} number={p.number} />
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

const RECEIPT_STATUS: Record<Receipt['status'], { label: string; tone: Tone }> = {
  done: { label: 'Пробит', tone: 'ok' },
  pending: { label: 'Печатается', tone: 'info' },
  needs_correction: { label: 'Не пробит', tone: 'danger' },
};

type MoneyForm = 'advance' | 'debt' | 'refund';

function Payments({ patientId, advanceKop, debtKop }: { patientId: string; advanceKop: number; debtKop: number }) {
  const { can } = useSession();
  const receipts = useReceiptsOf(patientId);
  const wantDebt = useSearchParams()[0].get('form') === 'debt' && can('payment.create');
  const [form, setForm] = useState<MoneyForm | null>(wantDebt ? 'debt' : null);
  const toggle = (f: MoneyForm) => setForm((x) => (x === f ? null : f));
  if (receipts.isLoading) return <Loading />;
  if (fatal(receipts.error) || !receipts.data) return <ErrorState error={receipts.error} />;
  return (
    <div className={s.payments}>
      {can('payment.create') && (
        <div className={s.actions}>
          <Button aria-expanded={form === 'advance'} onClick={() => toggle('advance')}>
            Принять аванс
          </Button>
          {(debtKop > 0 || form === 'debt') && (
            <Button aria-expanded={form === 'debt'} onClick={() => toggle('debt')}>
              Погасить долг
            </Button>
          )}
          {can('refund.create') && (
            <Button aria-expanded={form === 'refund'} onClick={() => toggle('refund')}>
              Вернуть деньги
            </Button>
          )}
        </div>
      )}
      {form === 'advance' && <AdvanceForm patientId={patientId} advanceKop={advanceKop} />}
      {form === 'debt' && <DebtForm patientId={patientId} debtKop={debtKop} />}
      {form === 'refund' && <RefundForm patientId={patientId} />}
      {receipts.data.length === 0 ? (
        <Empty>Чеков нет.</Empty>
      ) : (
        <Table caption="Чеки пациента">
          <thead>
            <tr>
              <th>Дата</th>
              <th>Чек</th>
              <th>Позиции</th>
              <th className={numClass}>Деньги</th>
              <th>Касса</th>
            </tr>
          </thead>
          <tbody>
            {receipts.data.map((r) => (
              <tr key={r.id}>
                <td>{formatDate(r.createdAt)}</td>
                <td>
                  № {r.number}
                  {r.refund && <Badge tone="warn">Возврат</Badge>}
                </td>
                <td>
                  {r.lines.map((l, i) => (
                    <div key={i}>
                      {l.name} · «{l.attribute}»
                    </div>
                  ))}
                  {!!r.advanceKop && <div className={s.muted}>{r.refund ? 'Вернули на аванс' : 'Зачли аванс'}: {formatKop(r.advanceKop)}</div>}
                </td>
                <td className={numClass}>
                  {r.refund && '−'}
                  {formatKop(r.tenders.reduce((n, t) => n + t.amountKop, 0))}
                </td>
                <td>
                  <Badge tone={RECEIPT_STATUS[r.status].tone}>{RECEIPT_STATUS[r.status].label}</Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}

/** Жалобы при обращении (замечание 4): активные сверху, закрытые — история. */
function Complaints({ summary }: { summary: PatientSummary }) {
  const { can } = useSession();
  const toast = useToast();
  const p = summary.patient;
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const [closing, setClosing] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const add = useOperationalMutation((a: { text: string }) => api.addComplaint(p.id, a.text));
  const resolve = useOperationalMutation((a: { id: string; reason: string }) => api.resolveComplaint(p.id, a.id, a.reason));
  const canAdd = can('appointment.create') || can('encounter.edit');
  const active = p.complaints.filter((c) => c.status === 'active');
  const resolved = p.complaints.filter((c) => c.status === 'resolved');

  return (
    <Card aria-labelledby="complaints-title">
      <h2 id="complaints-title">Жалобы</h2>
      <div className={s.complaints}>
        {active.length === 0 && <span className={s.muted}>Активных жалоб нет.</span>}
        {active.map((c) => (
          <div key={c.id} className={s.complaint}>
            <Badge tone="warn">Жалоба</Badge>
            <span>{c.text}</span>
            <span className={s.muted}>
              {formatDate(c.createdAt)} · {c.createdBy}
              {c.appointmentId ? ' · закроется с приёмом' : ''}
            </span>
            {can('patient.card.view') &&
              canAdd &&
              (closing === c.id ? (
                <div className={s.complaintActions}>
                  <TextField label="Почему закрываете" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Например: прошло само, пациент отказался" />
                  <Button
                    onClick={() =>
                      resolve.mutate(
                        { id: c.id, reason },
                        {
                          onSuccess: () => {
                            setClosing(null);
                            setReason('');
                            toast.notify('Жалоба закрыта.');
                          },
                          onError: toast.fail,
                        },
                      )
                    }
                    disabled={!reason.trim() || resolve.isPending}
                  >
                    Закрыть
                  </Button>
                  <Button variant="ghost" onClick={() => setClosing(null)}>
                    Отмена
                  </Button>
                </div>
              ) : (
                <Button variant="ghost" onClick={() => setClosing(c.id)}>
                  Закрыть жалобу
                </Button>
              ))}
          </div>
        ))}
        {canAdd &&
          (adding ? (
            <div className={s.complaints}>
              <TextArea label="Жалоба со слов пациента" rows={2} value={text} onChange={(e) => setText(e.target.value)} />
              <div className={s.complaintActions}>
                <Button
                  variant="primary"
                  disabled={!text.trim() || add.isPending}
                  onClick={() =>
                    add.mutate(
                      { text },
                      {
                        onSuccess: () => {
                          setAdding(false);
                          setText('');
                          toast.notify('Жалоба добавлена. Пациент выделен в расписании и списке.');
                        },
                        onError: toast.fail,
                      },
                    )
                  }
                >
                  Сохранить
                </Button>
                <Button variant="ghost" onClick={() => setAdding(false)}>
                  Отмена
                </Button>
              </div>
            </div>
          ) : (
            <Button onClick={() => setAdding(true)}>+ Добавить жалобу</Button>
          ))}
        {resolved.length > 0 && (
          <details>
            <summary>Закрытые ({resolved.length})</summary>
            <div className={s.complaints}>
              {resolved.map((c) => (
                <div key={c.id} className={`${s.complaint} ${s.complaintResolved}`}>
                  <span>{c.text}</span>
                  <span>
                    {formatDate(c.createdAt)} → {c.resolvedAt ? formatDate(c.resolvedAt) : '—'} · {c.resolveReason}
                  </span>
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
    </Card>
  );
}

/** Маркеры (замечание 6): системные только показываем, ручные — из справочника. */
function Markers({ summary }: { summary: PatientSummary }) {
  const { can } = useSession();
  const toast = useToast();
  const defs = useDirectory().data?.markers ?? [];
  const p = summary.patient;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<MarkerCode[]>(p.markers);
  const save = useOperationalMutation((codes: MarkerCode[]) => api.setMarkers(p.id, codes));
  const manual = defs.filter((d) => !d.system);
  const system = summary.markers.filter((m) => defs.find((d) => d.code === m)?.system && m !== 'medical');

  return (
    <Card aria-labelledby="markers-title">
      <h2 id="markers-title">Маркеры</h2>
      {system.length > 0 && (
        <span>
          <span className={s.muted}>Ставит система: </span>
          <MarkerChips codes={system} defs={defs} />
        </span>
      )}
      {editing ? (
        <>
          <fieldset className={s.markerEdit}>
            <legend className="visually-hidden">Ручные маркеры</legend>
            {manual.map((d) => (
              <label key={d.code}>
                <input
                  type="checkbox"
                  checked={draft.includes(d.code)}
                  onChange={(e) => setDraft((x) => (e.target.checked ? [...x, d.code] : x.filter((c) => c !== d.code)))}
                />
                {d.label}
              </label>
            ))}
          </fieldset>
          <div className={s.complaintActions}>
            <Button
              variant="primary"
              disabled={save.isPending}
              onClick={() =>
                save.mutate(draft, {
                  onSuccess: () => {
                    setEditing(false);
                    toast.notify('Маркеры сохранены.');
                  },
                  onError: toast.fail,
                })
              }
            >
              Сохранить
            </Button>
            <Button variant="ghost" onClick={() => setEditing(false)}>
              Отмена
            </Button>
          </div>
        </>
      ) : (
        <>
          {p.markers.length > 0 ? <MarkerChips codes={p.markers} defs={defs} /> : <span className={s.muted}>Ручных маркеров нет.</span>}
          {can('patient.edit') && can('appointment.manage') && (
            <Button
              onClick={() => {
                setDraft(p.markers);
                setEditing(true);
              }}
            >
              Изменить маркеры
            </Button>
          )}
        </>
      )}
      <span className={s.muted}>Только из справочника. Оценочные метки о пациенте не ведём: пациент вправе запросить свои данные.</span>
    </Card>
  );
}
