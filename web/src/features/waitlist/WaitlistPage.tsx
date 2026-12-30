import { useEffect, useState } from 'react';
import { Link, useNavigationType, useSearchParams } from 'react-router';
import { useSession } from '../../app/session';
import { fatal } from '../../data/connection';
import { api } from '../../data/api';
import type { NewWaitlistInput, WaitlistItem } from '../../data/contract';
import { useDirectory, useOperationalMutation, usePatients, useWaitlist } from '../../data/queries';
import { formatDate } from '../../domain/time';
import type { Employee, MarkerDef } from '../../domain/types';
import {
  Badge,
  Button,
  Callout,
  Card,
  DoctorName,
  Empty,
  ErrorState,
  LinkButton,
  Loading,
  MarkerChips,
  PageHeader,
  Segmented,
  SelectField,
  Table,
  TextArea,
  TextField,
  useDebounced,
  useToast,
} from '../../ui';
import { ANY_DOCTOR, filterWaitlist, type WaitlistFilter } from './filter';
import { parseWaitlistSort, sortWaitlist, WAITLIST_SORTS } from './sort';
import { draftProblems, draftToInput, WaitlistFields, type WaitlistDraft } from './WaitlistFields';
import s from './waitlist.module.css';

/** Лист ожидания (замечание 1, новое требование РАС-09). */
export function WaitlistPage() {
  const list = useWaitlist();
  const dir = useDirectory();
  const { today } = useSession();
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useSearchParams();
  const navigation = useNavigationType();
  // Роутер меняет адрес с задержкой. Поля живут на своём состоянии, иначе прыгает курсор и теряется быстрый выбор.
  const [params, setParams] = useState(url);
  useEffect(() => {
    // Свои изменения пишем через replace; остальное пришло извне, например повторный клик по меню.
    if (navigation !== 'REPLACE') setParams(url);
  }, [url, navigation]);
  const sort = parseWaitlistSort(params.get('sort'));
  const setParam = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next);
    setUrl(next, { replace: true });
  };

  if (list.isLoading || dir.isLoading) return <Loading what="Загружаю лист ожидания" />;
  if (fatal(list.error) || fatal(dir.error) || !list.data || !dir.data) return <ErrorState error={list.error ?? dir.error} />;
  const employees = dir.data.employees;
  const working = employees.filter((e) => !e.dismissed);
  const filter: WaitlistFilter = {
    topic: params.get('q') ?? '',
    specialty: params.get('spec') ?? '',
    doctorId: params.get('doctor') ?? '',
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
  };
  const filtered = Object.values(filter).some(Boolean);
  const rows = sortWaitlist(filterWaitlist(list.data, filter, employees), sort);
  const picked = working.find((e) => e.id === filter.doctorId);

  return (
    <>
      <PageHeader
        title="Лист ожидания"
        actions={
          <Button variant="primary" onClick={() => setAdding(true)} disabled={adding}>
            + Добавить в лист
          </Button>
        }
      />
      {adding && <AddForm onDone={() => setAdding(false)} />}
      {list.data.length === 0 ? (
        <Empty>В листе ожидания никого нет.</Empty>
      ) : (
        <>
          <div role="search" aria-label="Фильтры листа ожидания" className={s.filters}>
            <TextField label="Тема или комментарий" type="search" value={filter.topic} onChange={(e) => setParam({ q: e.target.value })} placeholder="Например: пломба" />
            <SelectField
              label="Специализация"
              value={filter.specialty}
              onChange={(e) => setParam({ spec: e.target.value, ...(picked && e.target.value && picked.specialty !== e.target.value && { doctor: '' }) })}
            >
              <option value="">Все</option>
              {[...new Set(working.map((e) => e.specialty))].map((sp) => (
                <option key={sp}>{sp}</option>
              ))}
            </SelectField>
            <SelectField
              label="Врач"
              value={filter.doctorId}
              onChange={(e) => setParam({ doctor: e.target.value })}
              hint={picked && `Вместе с теми, кому подойдёт любой ${picked.specialty}.`}
            >
              <option value="">Все врачи</option>
              <option value={ANY_DOCTOR}>Только «Любой врач»</option>
              {working
                .filter((e) => !filter.specialty || e.specialty === filter.specialty)
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.shortName}
                  </option>
                ))}
            </SelectField>
            <TextField label="Период с" type="date" value={filter.from} onChange={(e) => setParam({ from: e.target.value })} />
            <TextField
              label="Период по"
              type="date"
              value={filter.to}
              min={filter.from || undefined}
              onChange={(e) => setParam({ to: e.target.value })}
              error={filter.from && filter.to && filter.to < filter.from ? 'Конец периода раньше начала' : undefined}
            />
          </div>
          {filtered && (
            <div className={s.found} role="status">
              Показано {rows.length} из {list.data.length}
              <Button variant="ghost" onClick={() => setParam({ q: '', spec: '', doctor: '', from: '', to: '' })}>
                Сбросить фильтры
              </Button>
            </div>
          )}
          <Segmented legend="Сортировка" options={WAITLIST_SORTS} value={sort} onChange={(v) => setParam({ sort: v === 'date' ? '' : v })} />
          {rows.length === 0 ? (
            <Empty>Под выбранные фильтры никто не подходит.</Empty>
          ) : (
            <Table caption={`Пациенты, которые ждут записи, ${WAITLIST_SORTS.find((o) => o.value === sort)!.caption}.`}>
              <thead>
                <tr>
                  <th>Пациент</th>
                  <th>К кому записать</th>
                  <th>Дата</th>
                  <th>Жалоба и комментарий</th>
                  <th>
                    <span className="visually-hidden">Действия</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((w) => (
                  <Row key={w.id} w={w} doctor={employees.find((e) => e.id === w.doctorId)} markers={dir.data!.markers} today={today} />
                ))}
              </tbody>
            </Table>
          )}
        </>
      )}
    </>
  );
}

function Row({ w, doctor, markers, today }: { w: WaitlistItem; doctor: Employee | undefined; markers: MarkerDef[]; today: string }) {
  const toast = useToast();
  const [removing, setRemoving] = useState(false);
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const move = useOperationalMutation((date: string) => api.moveWaitlistDate(w.id, date));
  const [reason, setReason] = useState('');
  const remove = useOperationalMutation((a: { reason: string }) => api.removeFromWaitlist(w.id, a.reason));
  const overdue = w.date < today;
  return (
    <tr>
      <td>
        <Link to={`/patients/${w.patientId}`} className={s.name}>
          {w.patientName}
        </Link>
        <div className={s.muted}>{w.patientPhone}</div>
        <MarkerChips codes={w.markers.filter((m) => m !== 'complaint')} defs={markers} max={3} compact />
      </td>
      <td>
        <div className={s.doctor}>
          {doctor ? <DoctorName doctor={doctor} today={today} full /> : <b>Любой врач</b>}
        </div>
        <div className={s.spec}>{w.specialty}</div>
      </td>
      <td>
        {formatDate(w.date)}
        {overdue && (
          <div>
            <Badge tone="warn">Дата прошла</Badge>
          </div>
        )}
      </td>
      <td>
        {w.complaint && (
          <div>
            {w.complaint}
          </div>
        )}
        {w.cancelledVisit && (
          <>
            {!w.complaint && <div>{w.cancelledVisit.title}</div>}
            <div className={s.muted}>Отменён визит {formatDate(w.cancelledVisit.start)}</div>
          </>
        )}
        {w.note && <div className={s.muted}>{w.note}</div>}
        <div className={s.muted}>
          Добавил(а) {w.createdBy}, {formatDate(w.createdAt)}
        </div>
      </td>
      <td className={s.actions}>
        {moveTo !== null ? (
          <>
            <TextField
              label="Новая дата"
              type="date"
              value={moveTo}
              min={today}
              onChange={(e) => setMoveTo(e.target.value)}
              error={moveTo && moveTo < today ? 'Эта дата уже прошла' : undefined}
              autoFocus
            />
            <Button
              variant="primary"
              disabled={!moveTo || moveTo < today || moveTo === w.date || move.isPending}
              onClick={() =>
                move.mutate(moveTo, {
                  onSuccess: () => {
                    // Строка может уйти из списка по фильтру периода, поэтому дату называем в сообщении.
                    toast.notify(`${w.patientName}: дата перенесена на ${formatDate(moveTo)}.`);
                    setMoveTo(null);
                  },
                  onError: toast.fail,
                })
              }
            >
              Перенести
            </Button>
            <Button variant="ghost" onClick={() => setMoveTo(null)}>
              Отмена
            </Button>
          </>
        ) : removing ? (
          <>
            <TextField label="Причина" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Записался сам, передумал…" />
            <Button
              disabled={!reason.trim() || remove.isPending}
              onClick={() => remove.mutate({ reason }, { onSuccess: () => toast.notify('Пациент снят с листа ожидания.'), onError: toast.fail })}
            >
              Снять
            </Button>
            <Button variant="ghost" onClick={() => setRemoving(false)}>
              Отмена
            </Button>
          </>
        ) : (
          <>
            <LinkButton to={`/booking?waitlist=${w.id}&patient=${w.patientId}&date=${overdue ? today : w.date}`}>
              Записать
            </LinkButton>
            <Button onClick={() => setMoveTo(overdue ? '' : w.date)}>Перенести дату</Button>
            <Button variant="danger" onClick={() => setRemoving(true)}>
              Снять с листа
            </Button>
          </>
        )}
      </td>
    </tr>
  );
}

function AddForm({ onDone }: { onDone: () => void }) {
  const { today } = useSession();
  const toast = useToast();
  const [q, setQ] = useState('');
  const found = usePatients(useDebounced(q));
  const [patientId, setPatientId] = useState('');
  const [draft, setDraft] = useState<WaitlistDraft>({ specialty: '', doctorId: '', date: '', note: '' });
  const [complaint, setComplaint] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const add = useOperationalMutation((input: NewWaitlistInput) => api.addToWaitlist(input));

  const problems = [!patientId && 'Выберите пациента.', ...draftProblems(draft, today)].filter(Boolean) as string[];

  const submit = () => {
    setSubmitted(true);
    if (problems.length) return;
    add.mutate(
      {
        ...draftToInput(draft),
        patientId,
        complaint: complaint.trim() || undefined,
      },
      {
        onSuccess: () => {
          toast.notify('Пациент добавлен в лист ожидания.');
          onDone();
        },
        onError: toast.fail,
      },
    );
  };

  return (
    <Card aria-labelledby="wl-add">
      <h2 id="wl-add">Добавить в лист ожидания</h2>
      <div className={s.grid}>
        <div>
          <TextField label="Пациент: часть ФИО или телефона *" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          <div role="radiogroup" aria-label="Найденные пациенты" className={s.results}>
            {(found.data ?? []).slice(0, q ? 6 : 0).map((p) => (
              <label key={p.id} className={`${s.result} ${patientId === p.id ? s.resultSelected : ''}`}>
                <input type="radio" name="wl-patient" className="visually-hidden" checked={patientId === p.id} onChange={() => setPatientId(p.id)} />
                <b>{p.fullName}</b> <span className={s.muted}>{p.phone}</span>
              </label>
            ))}
          </div>
        </div>
        <WaitlistFields value={draft} onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))} />
        <TextArea label="Жалоба со слов пациента" rows={2} value={complaint} onChange={(e) => setComplaint(e.target.value)} />
      </div>
      {submitted && problems.length > 0 && (
        <Callout tone="danger" role="alert">
          {problems.map((p) => (
            <span key={p}>{p}</span>
          ))}
        </Callout>
      )}
      <div className={s.formActions}>
        <Button variant="primary" onClick={submit} disabled={add.isPending}>
          Добавить
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}
