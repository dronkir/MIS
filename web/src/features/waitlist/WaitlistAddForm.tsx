import { useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { NewWaitlistInput } from '../../data/contract';
import { useOperationalMutation, usePatients, useWaitlist } from '../../data/queries';
import { formatDate } from '../../domain/time';
import { Button, Callout, TextArea, TextField, useDebounced, useToast } from '../../ui';
import { draftProblems, draftToInput, WaitlistFields, type WaitlistDraft } from './WaitlistFields';
import s from './waitlist.module.css';

/** Новая задача листа ожидания. Из карточки пациента пациент уже известен, из листа его ищут. */
export function WaitlistAddForm({ patientId: known, onDone }: { patientId?: string; onDone: () => void }) {
  const { today } = useSession();
  const toast = useToast();
  const [q, setQ] = useState('');
  const found = usePatients(useDebounced(q));
  const [patientId, setPatientId] = useState(known ?? '');
  const [draft, setDraft] = useState<WaitlistDraft>({ taskType: '', specialty: '', doctorId: '', date: '', note: '' });
  const [complaint, setComplaint] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const add = useOperationalMutation((input: NewWaitlistInput) => api.addToWaitlist(input));
  const twins = (useWaitlist().data ?? []).filter((w) => w.patientId === patientId && w.specialty === draft.specialty);

  const problems = [!patientId && 'Выберите пациента.', ...draftProblems(draft, today)].filter(Boolean) as string[];

  const submit = () => {
    setSubmitted(true);
    if (problems.length) return;
    add.mutate(
      { ...draftToInput(draft), patientId, complaint: complaint.trim() || undefined },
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
    <div className={s.form}>
      <div className={s.grid}>
        {!known && (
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
        )}
        <WaitlistFields value={draft} onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))} />
        <TextArea label="Жалоба со слов пациента" className={s.wide} rows={2} maxLength={1000} value={complaint} onChange={(e) => setComplaint(e.target.value)} />
      </div>
      {twins.length > 0 && (
        <Callout tone="warn" title="Пациент уже ждёт к этой специализации">
          {twins.map((w) => (
            <span key={w.id}>
              {[w.taskType, w.doctorName ?? 'любой врач', formatDate(w.date)].filter(Boolean).join(', ')}. Проверьте, нужна ли вторая задача.
            </span>
          ))}
        </Callout>
      )}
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
    </div>
  );
}
