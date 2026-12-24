import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { NewWaitlistInput, WaitlistItem } from '../../data/contract';
import { useDirectory, useOperationalMutation, usePatients, useWaitlist } from '../../data/queries';
import { addDays, formatDate } from '../../domain/time';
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
import { parseWaitlistSort, sortWaitlist, WAITLIST_SORTS, type WaitlistSort } from './sort';
import s from './waitlist.module.css';

/** Лист ожидания (замечание 1, новое требование РАС-09). */
export function WaitlistPage() {
  const list = useWaitlist();
  const dir = useDirectory();
  const { today } = useSession();
  const [adding, setAdding] = useState(false);
  const [params, setParams] = useSearchParams();
  const sort = parseWaitlistSort(params.get('sort'));
  const setSort = (v: WaitlistSort) => {
    const next = new URLSearchParams(params);
    if (v === 'date') next.delete('sort');
    else next.set('sort', v);
    setParams(next, { replace: true });
  };

  if (list.isLoading || dir.isLoading) return <Loading what="Загружаю лист ожидания" />;
  if (list.error || dir.error || !list.data || !dir.data) return <ErrorState error={list.error ?? dir.error} />;
  const employees = dir.data.employees;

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
          <Segmented legend="Сортировка" options={WAITLIST_SORTS} value={sort} onChange={setSort} />
          <Table caption={`Пациенты, которые ждут записи, ${WAITLIST_SORTS.find((o) => o.value === sort)!.caption}.`}>
            <thead>
              <tr>
                <th>Пациент</th>
                <th>К кому записать</th>
                <th>Когда удобно</th>
                <th>Жалоба и комментарий</th>
                <th>
                  <span className="visually-hidden">Действия</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {sortWaitlist(list.data, sort).map((w) => (
                <Row key={w.id} w={w} doctor={employees.find((e) => e.id === w.doctorId)} markers={dir.data!.markers} today={today} />
              ))}
            </tbody>
          </Table>
        </>
      )}
    </>
  );
}

function Row({ w, doctor, markers, today }: { w: WaitlistItem; doctor: Employee | undefined; markers: MarkerDef[]; today: string }) {
  const toast = useToast();
  const [removing, setRemoving] = useState(false);
  const [reason, setReason] = useState('');
  const remove = useOperationalMutation((a: { reason: string }) => api.removeFromWaitlist(w.id, a.reason));
  const overdue = w.periodTo < today;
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
        {formatDate(w.periodFrom)} – {formatDate(w.periodTo)}
        {overdue && (
          <div>
            <Badge tone="warn">Срок прошёл</Badge>
          </div>
        )}
      </td>
      <td>
        {w.complaint && (
          <div>
            {w.complaint}
          </div>
        )}
        {w.note && <div className={s.muted}>{w.note}</div>}
        <div className={s.muted}>
          Добавил(а) {w.createdBy}, {formatDate(w.createdAt)}
        </div>
      </td>
      <td className={s.actions}>
        {removing ? (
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
            <LinkButton variant="primary" to={`/booking?waitlist=${w.id}&patient=${w.patientId}&date=${w.periodFrom < today ? today : w.periodFrom}`}>
              Записать
            </LinkButton>
            <Button variant="ghost" onClick={() => setRemoving(true)}>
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
  const dir = useDirectory();
  const [q, setQ] = useState('');
  const found = usePatients(useDebounced(q));
  const [patientId, setPatientId] = useState('');
  const [specialty, setSpecialty] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(addDays(today, 7));
  const [complaint, setComplaint] = useState('');
  const [note, setNote] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const add = useOperationalMutation((input: NewWaitlistInput) => api.addToWaitlist(input));

  const employees = (dir.data?.employees ?? []).filter((e) => !e.dismissed);
  const specialties = [...new Set(employees.map((e) => e.specialty))];
  const problems = [
    !patientId && 'Выберите пациента.',
    !specialty && 'Укажите специализацию.',
    to < from && 'Конец периода раньше начала.',
  ].filter(Boolean) as string[];

  const submit = () => {
    setSubmitted(true);
    if (problems.length) return;
    add.mutate(
      {
        patientId,
        specialty,
        doctorId: doctorId || undefined,
        periodFrom: from,
        periodTo: to,
        complaint: complaint.trim() || undefined,
        note: note.trim() || undefined,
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
        <SelectField
          label="Специализация *"
          value={specialty}
          onChange={(e) => {
            setSpecialty(e.target.value);
            setDoctorId('');
          }}
        >
          <option value="">— выберите —</option>
          {specialties.map((sp) => (
            <option key={sp}>{sp}</option>
          ))}
        </SelectField>
        <SelectField label="Врач" value={doctorId} onChange={(e) => setDoctorId(e.target.value)} disabled={!specialty} hint="Пусто — любой врач специализации: так пациент дождётся быстрее.">
          <option value="">Любой врач</option>
          {employees
            .filter((e) => e.specialty === specialty)
            .map((e) => (
              <option key={e.id} value={e.id}>
                {e.fullName}
              </option>
            ))}
        </SelectField>
        <TextField label="Удобно с" type="date" value={from} min={today} onChange={(e) => setFrom(e.target.value)} />
        <TextField label="по" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        <TextArea label="Жалоба со слов пациента" rows={2} value={complaint} onChange={(e) => setComplaint(e.target.value)} />
        <TextField label="Комментарий" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Например: только после 18:00" />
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
