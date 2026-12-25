import { useState } from 'react';
import { Link } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { AppointmentView } from '../../data/contract';
import { useDirectory, useOperationalMutation, useRange, useRecalls } from '../../data/queries';
import { canChangeConfirmation } from '../../domain/appointment';
import { telHref } from '../../domain/masks';
import { addDays, formatDate, formatDayMonth, hhmm } from '../../domain/time';
import type { RecallOutcome, RecallTask } from '../../domain/types';
import { Badge, Button, Card, Empty, ErrorState, LinkButton, Loading, Modal, PageHeader, Table, TextField, useToast } from '../../ui';
import { CancelVisitModal } from '../shared/CancelVisitModal';
import { ReasonModal } from '../shared/ReasonModal';
import { useCancelRequests } from '../shared/useCancelRequests';
import b from '../shared/backoffice.module.css';

const OUTCOME: Record<RecallOutcome, string> = { no_answer: 'не дозвонились', call_later: 'просит перезвонить', declined: 'отказался' };
/** За сколько дней вперёд обзваниваем тех, кто не подтвердил визит. */
const CONFIRM_DAYS = 2;

/** ДНВ-07 и подтверждение визитов: всё, кому сегодня звонить, на одном экране и с итогом звонка. */
export function RecallsPage() {
  return (
    <>
      <PageHeader title="Позвонить" />
      <CancelRequests />
      <Unconfirmed />
      <Recalls />
    </>
  );
}

/** Номер и предупреждение, если пациент просил ему не звонить. */
const Phone = ({ value, noCalls }: { value: string; noCalls?: boolean }) => (
  <>
    <a href={telHref(value)} className={b.code}>
      {value}
    </a>
    {noCalls && <Badge tone="warn">Просил не звонить</Badge>}
  </>
);

function CancelRequests() {
  const toast = useToast();
  const list = useCancelRequests();
  const doctors = useDirectory().data?.employees ?? [];
  const [cancelling, setCancelling] = useState<AppointmentView | null>(null);
  const keep = useOperationalMutation((a: AppointmentView) => api.resolveCancelRequest(a.id, false));
  if (list.length === 0) return null;
  return (
    <Card aria-labelledby="cancel-title">
      <h2 id="cancel-title">Просят отменить визит: {list.length}</h2>
      <Table caption="Пациенты, которые ответили на напоминание «отменить»">
        <thead>
          <tr>
            <th>Визит</th>
            <th>Пациент</th>
            <th>Телефон</th>
            <th>Врач и услуга</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {list.map((a) => (
            <tr key={a.id}>
              <td className={b.code}>
                {formatDayMonth(a.start)}, <b>{hhmm(a.start)}</b>
              </td>
              <td>
                <Link to={`/patients/${a.patientId}`}>{a.patientFullName}</Link>
              </td>
              <td>
                <Phone value={a.patientPhone} noCalls={a.markers.includes('no_calls')} />
              </td>
              <td>
                {doctors.find((d) => d.id === a.doctorId)?.shortName}
                <span className={b.muted}>{a.title}</span>
              </td>
              <td>
                <div className={b.formActions}>
                  <Button disabled={keep.isPending} onClick={() => keep.mutate(a, { onSuccess: () => toast.notify(`${a.patientShortName} придёт: запись подтверждена.`), onError: toast.fail })}>
                    Пациент придёт
                  </Button>
                  <LinkButton variant="ghost" to={`/booking?reschedule=${a.id}`}>
                    Перенести
                  </LinkButton>
                  <Button variant="danger" onClick={() => setCancelling(a)}>
                    Отменить визит
                  </Button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      {cancelling && <CancelVisitModal visit={cancelling} initialReason="Просьба пациента" onClose={() => setCancelling(null)} />}
    </Card>
  );
}

function Unconfirmed() {
  const { today, now, can } = useSession();
  const toast = useToast();
  const range = useRange(today, addDays(today, CONFIRM_DAYS - 1));
  const doctors = useDirectory().data?.employees ?? [];
  const confirm = useOperationalMutation((a: AppointmentView) => api.setStatus(a.id, 'confirmed', a.version));
  if (range.isLoading) return <Loading />;
  if (range.error && !range.data) return <ErrorState error={range.error} />;
  const list = (range.data ?? [])
    .flatMap((d) => d.appointments)
    .filter((a) => a.status === 'booked' && !a.cancelRequestedAt && canChangeConfirmation(a, now, can))
    .sort((x, y) => x.start.localeCompare(y.start));
  return (
    <Card aria-labelledby="confirm-title">
      <h2 id="confirm-title">Подтвердить визит, сегодня и завтра: {list.length}</h2>
      {list.length === 0 ? (
        <Empty>Все подтвердили.</Empty>
      ) : (
        <Table caption="Пациенты, которые не подтвердили визит">
          <thead>
            <tr>
              <th>Визит</th>
              <th>Пациент</th>
              <th>Телефон</th>
              <th>Врач и услуга</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((a) => (
              <tr key={a.id}>
                <td className={b.code}>
                  {formatDayMonth(a.start)}, <b>{hhmm(a.start)}</b>
                </td>
                <td>
                  <Link to={`/patients/${a.patientId}`}>{a.patientFullName}</Link>
                </td>
                <td>
                  <Phone value={a.patientPhone} noCalls={a.markers.includes('no_calls')} />
                </td>
                <td>
                  {doctors.find((d) => d.id === a.doctorId)?.shortName}
                  <span className={b.muted}>{a.title}</span>
                </td>
                <td>
                  <div className={b.formActions}>
                    <Button
                      disabled={confirm.isPending}
                      aria-label={`Подтвердил: ${a.patientShortName}, ${hhmm(a.start)}`}
                      onClick={() => confirm.mutate(a, { onSuccess: () => toast.notify(`Запись подтверждена: ${a.patientShortName}, ${hhmm(a.start)}.`), onError: toast.fail })}
                    >
                      Подтвердил
                    </Button>
                    <LinkButton variant="ghost" to={`/booking?reschedule=${a.id}`}>
                      Перенести
                    </LinkButton>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

function Recalls() {
  const toast = useToast();
  const recalls = useRecalls();
  const [later, setLater] = useState<RecallTask | null>(null);
  const [declined, setDeclined] = useState<RecallTask | null>(null);
  const log = useOperationalMutation((x: { id: string; outcome: RecallOutcome; nextDate?: string; note?: string }) => api.logRecall(x.id, x.outcome, x.nextDate, x.note));

  if (recalls.isLoading) return <Loading />;
  if (recalls.error && !recalls.data) return <ErrorState error={recalls.error} />;
  const list = recalls.data ?? [];
  return (
    <Card aria-labelledby="recall-title">
      <h2 id="recall-title">Записать на повторный визит: {list.length}</h2>
      {list.length === 0 ? (
        <Empty>Звонить сегодня некому.</Empty>
      ) : (
        <Table caption="Пациенты, которым врач назначил повторный визит">
          <thead>
            <tr>
              <th>Пациент</th>
              <th>Телефон</th>
              <th>Причина и звонки</th>
              <th>Срок</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((r) => {
              const last = r.attempts.at(-1);
              return (
                <tr key={r.id}>
                  <td>
                    <Link to={`/patients/${r.patientId}`} className={b.code}>{r.patientName}</Link>
                  </td>
                  <td>
                    <Phone value={r.patientPhone} noCalls={r.noCalls} />
                  </td>
                  <td>
                    {r.reason}
                    <span className={b.muted}>
                      {last ? `Звонков: ${r.attempts.length}. Последний ${formatDate(last.at)} в ${hhmm(last.at)}: ${OUTCOME[last.outcome]}${last.note ? `, ${last.note}` : ''} (${last.by})` : 'Ещё не звонили'}
                    </span>
                  </td>
                  <td className={b.code}>{formatDate(r.dueDate)}</td>
                  <td>
                    <div className={b.formActions}>
                      <LinkButton to={`/booking?patient=${r.patientId}`}>Записать</LinkButton>
                      <Button
                        variant="ghost"
                        disabled={log.isPending}
                        onClick={() => log.mutate({ id: r.id, outcome: 'no_answer' }, { onSuccess: () => toast.notify('Отмечено: не дозвонились. Пациент остаётся в списке.'), onError: toast.fail })}
                      >
                        Не дозвонились
                      </Button>
                      <Button variant="ghost" onClick={() => setLater(r)}>
                        Перезвонить позже
                      </Button>
                      <Button variant="danger" onClick={() => setDeclined(r)}>
                        Отказался
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
      {later && <CallLater task={later} onClose={() => setLater(null)} run={(nextDate, note) => log.mutateAsync({ id: later.id, outcome: 'call_later', nextDate, note })} />}
      {declined && (
        <ReasonModal
          title={`${declined.patientName}: отказ от повторного визита`}
          text="Пациент уйдёт из списка. Причина останется в истории звонков."
          action="Записать отказ"
          onClose={() => setDeclined(null)}
          run={(note) => log.mutateAsync({ id: declined.id, outcome: 'declined', note })}
        />
      )}
    </Card>
  );
}

function CallLater({ task, onClose, run }: { task: RecallTask; onClose: () => void; run: (date: string, note: string) => Promise<unknown> }) {
  const { today } = useSession();
  const toast = useToast();
  const tomorrow = addDays(today, 1);
  const [date, setDate] = useState(tomorrow);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await run(date, note.trim());
      toast.notify(`Перезвоним ${formatDate(date)}: до этого дня пациента в списке не будет.`);
      onClose();
    } catch (e) {
      toast.fail(e);
      setBusy(false);
    }
  };
  return (
    <Modal open title={`${task.patientName}: когда перезвонить`} onClose={onClose}>
      <TextField label="Дата звонка" type="date" min={tomorrow} value={date} onChange={(e) => setDate(e.target.value)} />
      <TextField label="Комментарий" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Например: после 18:00" />
      <div className={b.formActions}>
        <Button variant="primary" disabled={busy || date < tomorrow} onClick={() => void submit()}>
          Сохранить
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Закрыть
        </Button>
      </div>
    </Modal>
  );
}
