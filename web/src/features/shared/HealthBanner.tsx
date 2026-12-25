/**
 * Анкета здоровья «всегда под рукой»: полоса над любым экраном пациента.
 * В полосе — только проблемы (ответы «да» и «не знаю»), критичные первыми.
 * Кнопка «Анкета» открывает те же проблемы с подробностями, полную анкету
 * и, для врача, заполнение вместе с пациентом. Горячая клавиша — Alt+А (Alt+F на латинице).
 */
import { useEffect, useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import { useOperationalMutation, usePatientSummary } from '../../data/queries';
import {
  HEALTH_STATUS_TEXT,
  healthFormStatus,
  healthProblems,
  questionsFor,
  validateAnswers,
  type HealthAnswers,
  type HealthAnswerValue,
  type HealthFormStatus,
  type HealthQuestionId,
} from '../../domain/healthForm';
import { formatDate } from '../../domain/time';
import type { Patient } from '../../domain/types';
import { Badge, Button, Callout, MedicalBanner, Modal, Segmented, TextField, useToast } from '../../ui';
import s from './HealthBanner.module.css';

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ');

const ANSWER_LABEL: Record<HealthAnswerValue, string> = { yes: 'Да', no: 'Нет', unknown: 'Не знает' };

export function HealthBanner({
  patientId,
  hasAlert,
  alerts,
  note,
  sticky,
}: {
  patientId: string;
  hasAlert: boolean;
  alerts: string[];
  note?: string;
  /** Закрепить полосу при прокрутке (экран приёма). */
  sticky?: boolean;
}) {
  const { can, today } = useSession();
  const medical = can('patient.medical.view');
  const summary = usePatientSummary(medical ? patientId : undefined);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!medical || !sticky) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && (e.code === 'KeyF' || e.key.toLowerCase() === 'а')) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [medical, sticky]);

  // Администратор видит только факт: ни ответов, ни текста проблем (ПАЦ-04).
  if (!medical) return <MedicalBanner hasAlert={hasAlert} alerts={[]} note={note} />;
  const patient = summary.data?.patient;
  if (!patient) return <MedicalBanner hasAlert={hasAlert} alerts={alerts} />;

  const form = patient.healthForm;
  const problems = healthProblems(form, patient.sex);
  const status = healthFormStatus(form, today);
  // Слова врача и то, что он подтвердил раньше: новая анкета пациента этого не отменяет.
  const extra = patient.medicalAlerts.filter((t) => !problems.some((p) => p.text === t));
  const tone = extra.length > 0 || problems.some((p) => p.severity === 'critical' && !p.unsure) ? 'danger' : problems.length > 0 || status !== 'ok' ? 'warn' : 'ok';
  const canEdit = can('health_form.edit');

  return (
    <>
      <section className={cx(s.bar, s[tone], sticky && s.sticky)} aria-label="Анкета здоровья">
        <span className={s.title}>Здоровье</span>
        {problems.map((p) => (
          <span key={p.id} className={cx(s.chip, p.severity === 'critical' && !p.unsure ? s.chipCritical : s.chipWarn)}>
            {p.text}
          </span>
        ))}
        {extra.map((t) => (
          <span key={t} className={cx(s.chip, s.chipCritical)}>
            {t}
          </span>
        ))}
        {problems.length === 0 && status === 'ok' && <span className={s.okText}>По анкете проблем нет</span>}
        {problems.length === 0 && status === 'unconfirmed' && <span className={s.okText}>Проблем не указано.</span>}
        {status !== 'ok' && <StatusLine status={status} filledAt={form?.filledAt} />}
        <span className={s.spacer} />
        {form && <span className={s.meta}>Анкета от {formatDate(form.filledAt)}</span>}
        <Button variant={status === 'missing' || status === 'expired' ? 'primary' : 'default'} onClick={() => setOpen(true)} aria-keyshortcuts={sticky ? 'Alt+F' : undefined}>
          {status === 'missing' && canEdit ? 'Заполнить анкету' : 'Анкета'}
        </Button>
      </section>
      <Modal open={open} title={`Анкета здоровья: ${patient.lastName} ${patient.firstName}`} onClose={() => setOpen(false)}>
        {open && <HealthFormDialog patient={patient} status={status} canEdit={canEdit} onClose={() => setOpen(false)} />}
      </Modal>
    </>
  );
}

function StatusLine({ status, filledAt }: { status: HealthFormStatus; filledAt?: string }) {
  return (
    <span className={s.status}>
      {HEALTH_STATUS_TEXT[status]}
      {status === 'expired' && filledAt ? `, от ${formatDate(filledAt)}` : ''}
    </span>
  );
}

type Mode = 'problems' | 'all' | 'edit';

function HealthFormDialog({ patient, status, canEdit, onClose }: { patient: Patient; status: HealthFormStatus; canEdit: boolean; onClose: () => void }) {
  const form = patient.healthForm;
  const [mode, setMode] = useState<Mode>(!form && canEdit ? 'edit' : 'problems');
  const toast = useToast();
  const confirm = useOperationalMutation(() => api.confirmHealthForm(patient.id, form!.version));
  const problems = healthProblems(form, patient.sex);
  const questions = questionsFor(patient.sex);

  if (mode === 'edit') return <HealthFormEditor patient={patient} onDone={() => setMode('problems')} onCancel={() => (form ? setMode('problems') : onClose())} />;

  return (
    <div className={s.dialog}>
      {form ? (
        <span className={s.meta}>
          {form.source === 'patient_online' ? 'Заполнил пациент онлайн' : `Заполнил врач с пациентом: ${form.filledBy}`} · {formatDate(form.filledAt)}
          {form.confirmedAt && form.source === 'patient_online' ? ` · подтвердил ${form.confirmedBy} ${formatDate(form.confirmedAt)}` : ''}
        </span>
      ) : (
        <Callout tone="warn" title="Анкеты нет">
          Пациент не заполнил анкету онлайн. Заполните её вместе с пациентом до осмотра.
        </Callout>
      )}
      {status === 'expired' && <Callout tone="warn">Анкете больше 12 месяцев. Перепроверьте ответы с пациентом и сохраните заново.</Callout>}
      {status === 'unconfirmed' && (
        <Callout tone="warn" title="Ответы со слов пациента, не проверены">
          Пройдите по проблемам с пациентом. Если всё верно, подтвердите; если нет, исправьте анкету.
        </Callout>
      )}

      {form && mode === 'problems' && (
        <>
          <h3 className={s.h3}>Проблемы ({problems.length})</h3>
          {problems.length === 0 ? (
            <p className={s.okText}>На все вопросы пациент ответил «нет».</p>
          ) : (
            <ul className={s.list}>
              {problems.map((p) => {
                const q = questions.find((x) => x.id === p.id)!;
                const a = form.answers[p.id]!;
                return (
                  <li key={p.id} className={s.row}>
                    <Badge tone={p.unsure ? 'warn' : p.severity === 'critical' ? 'danger' : 'warn'}>{p.unsure ? 'Не знает' : p.severity === 'critical' ? 'Важно' : 'Учесть'}</Badge>
                    <span>
                      <b>{q.short}</b>
                      {a.detail && <span>: {a.detail}</span>}
                      <span className={s.question}>{q.text}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {form && mode === 'all' && (
        <ul className={s.list} aria-label="Все ответы анкеты">
          {questions.map((q) => {
            const a = form.answers[q.id];
            return (
              <li key={q.id} className={cx(s.row, a?.value === 'no' && s.rowNo)}>
                <Badge tone={!a ? 'neutral' : a.value === 'no' ? 'ok' : a.value === 'unknown' ? 'warn' : q.severity === 'critical' ? 'danger' : 'warn'}>{a ? ANSWER_LABEL[a.value] : 'Нет ответа'}</Badge>
                <span>
                  {q.text}
                  {a?.detail && <b> {a.detail}</b>}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      <DoctorAlerts patient={patient} canEdit={canEdit} />

      <div className={s.actions}>
        {form && (
          <Button variant="ghost" onClick={() => setMode(mode === 'all' ? 'problems' : 'all')}>
            {mode === 'all' ? 'Только проблемы' : 'Вся анкета'}
          </Button>
        )}
        <span className={s.spacer} />
        {canEdit && status === 'unconfirmed' && (
          <Button
            onClick={() =>
              confirm.mutate(undefined, {
                onSuccess: () => toast.notify('Анкета подтверждена.'),
                onError: toast.fail,
              })
            }
            disabled={confirm.isPending}
          >
            Подтвердить ответы
          </Button>
        )}
        {canEdit && (
          <Button variant={status === 'ok' || status === 'unconfirmed' ? 'default' : 'primary'} onClick={() => setMode('edit')}>
            {form ? 'Изменить с пациентом' : 'Заполнить с пациентом'}
          </Button>
        )}
        <Button onClick={onClose}>Закрыть</Button>
      </div>
      {!canEdit && <span className={s.meta}>Заполнить и изменить анкету может только врач.</span>}
    </div>
  );
}

/** ПАЦ-03: предупреждения врача. Хранятся отдельно, новая анкета их не меняет. */
function DoctorAlerts({ patient, canEdit }: { patient: Patient; canEdit: boolean }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [removing, setRemoving] = useState<{ id: string; reason: string } | null>(null);
  const add = useOperationalMutation(() => api.addDoctorAlert(patient.id, text));
  const remove = useOperationalMutation((a: { id: string; reason: string }) => api.removeDoctorAlert(patient.id, a.id, a.reason));
  if (!canEdit && patient.doctorAlerts.length === 0) return null;

  return (
    <section aria-label="Предупреждения врача" className={s.dialog}>
      <h3 className={s.h3}>Предупреждения врача ({patient.doctorAlerts.length})</h3>
      {patient.doctorAlerts.length > 0 && (
        <ul className={s.list}>
          {patient.doctorAlerts.map((a) => (
            <li key={a.id} className={s.row}>
              <Badge tone="danger">Врач</Badge>
              <span>
                <b>{a.text}</b>
                <span className={s.question}>
                  {a.createdBy}, {formatDate(a.createdAt)}
                </span>
                {canEdit && removing?.id !== a.id && (
                  <Button variant="ghost" onClick={() => setRemoving({ id: a.id, reason: '' })}>
                    Снять
                  </Button>
                )}
                {removing?.id === a.id && (
                  <span className={s.alertForm}>
                    <TextField label="Почему снимаете" value={removing.reason} maxLength={300} onChange={(e) => setRemoving({ id: a.id, reason: e.target.value })} />
                    <Button
                      disabled={!removing.reason.trim() || remove.isPending}
                      onClick={() => remove.mutate(removing, { onSuccess: () => (setRemoving(null), toast.notify('Предупреждение снято.')), onError: toast.fail })}
                    >
                      Снять предупреждение
                    </Button>
                    <Button variant="ghost" onClick={() => setRemoving(null)}>
                      Отмена
                    </Button>
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <span className={s.alertForm}>
          <TextField label="Новое предупреждение" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} placeholder="Например: обморок при анестезии" />
          <Button disabled={!text.trim() || add.isPending} onClick={() => add.mutate(undefined, { onSuccess: () => (setText(''), toast.notify('Предупреждение добавлено.')), onError: toast.fail })}>
            Добавить
          </Button>
        </span>
      )}
      <span className={s.meta}>Новая анкета эти предупреждения не меняет.</span>
    </section>
  );
}

function HealthFormEditor({ patient, onDone, onCancel }: { patient: Patient; onDone: () => void; onCancel: () => void }) {
  const toast = useToast();
  const [answers, setAnswers] = useState<HealthAnswers>(() => structuredClone(patient.healthForm?.answers ?? {}));
  const [errors, setErrors] = useState<Partial<Record<HealthQuestionId, string>>>({});
  const save = useOperationalMutation(() => api.saveHealthForm(patient.id, answers));
  const questions = questionsFor(patient.sex);
  let lastGroup = '';

  const set = (id: HealthQuestionId, patch: Partial<{ value: HealthAnswerValue; detail: string }>) =>
    setAnswers((prev) => ({ ...prev, [id]: { value: prev[id]?.value ?? 'no', ...prev[id], ...patch } }));

  const submit = () => {
    const e = validateAnswers(answers, patient.sex);
    setErrors(e);
    if (Object.keys(e).length > 0) return;
    save.mutate(undefined, {
      onSuccess: () => {
        toast.notify('Анкета сохранена. Проблемы обновлены во всех экранах пациента.');
        onDone();
      },
      onError: toast.fail,
    });
  };
  const missing = Object.keys(errors).length;

  return (
    <div className={s.dialog}>
      <span className={s.meta}>Спросите пациента по каждому пункту. Ответы «да» и «не знает» станут медпредупреждением на всех экранах.</span>
      <div className={s.editor}>
        {questions.map((q) => {
          const a = answers[q.id];
          const head = q.group !== lastGroup ? (lastGroup = q.group) : null;
          return (
            <div key={q.id} className={s.q}>
              {head && <h3 className={s.h3}>{head}</h3>}
              <Segmented<HealthAnswerValue | ''>
                legend={q.text}
                options={[
                  { value: 'no', label: 'Нет' },
                  { value: 'yes', label: 'Да' },
                  { value: 'unknown', label: 'Не знает' },
                ]}
                value={a?.value ?? ''}
                onChange={(v) => v && set(q.id, { value: v })}
              />
              {a?.value === 'yes' && q.detail && (
                <TextField label={q.detail} value={a.detail ?? ''} onChange={(e) => set(q.id, { detail: e.target.value })} error={errors[q.id] && a.value === 'yes' ? 'Уточните ответ.' : undefined} />
              )}
              {errors[q.id] && !a && <span className={s.error}>Нужен ответ.</span>}
            </div>
          );
        })}
      </div>
      {missing > 0 && (
        <Callout tone="danger" role="alert">
          Не хватает {missing} ответов или уточнений. Анкету нельзя сохранить частично: пропущенный вопрос врач примет за «нет».
        </Callout>
      )}
      <div className={s.actions}>
        <span className={s.spacer} />
        <Button onClick={onCancel}>Отмена</Button>
        <Button variant="primary" onClick={submit} disabled={save.isPending}>
          Сохранить анкету
        </Button>
      </div>
    </div>
  );
}
