import { useMutation } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useState } from 'react';
import type { VisitPrep } from '../../domain/app';
import { ASK, ASK_ORDER, type AskedField, askedFieldError, isPassportField, maskPassport } from '../../domain/arrival';
import type { CabinetPerson } from '../../domain/cabinet';
import { type HealthAnswers, type HealthAnswerValue, questionsFor } from '../../domain/healthForm';
import { Button, Card, Segmented, TextField } from '../../ui';
import { BackButton, Problem } from '../cabinet/shared';
import { useApp } from './client';
import s from './app.module.css';

export type PrepPart = 'data' | 'health';
interface StepProps {
  person: CabinetPerson;
  prep: VisitPrep;
  onBack: () => void;
  onDone: (text: string) => Promise<void>;
}

/** Данные и анкета из дома. Вопросы и проверки те же, что в киоске. */
export function Prep({ part, ...props }: StepProps & { part: PrepPart }) {
  return (
    <ConsentGate needed={props.prep.consent} onBack={props.onBack}>
      {part === 'data' ? <DataForm {...props} /> : <HealthForm {...props} />}
    </ConsentGate>
  );
}

/** Письменного согласия ещё нет: берём его до ввода данных. */
export function ConsentGate({ needed, onBack, children }: { needed: boolean; onBack: () => void; children: ReactNode }) {
  const [agreed, setAgreed] = useState(!needed);
  if (agreed) return children;
  return (
    <>
      <BackButton onClick={onBack}>Назад</BackButton>
      <h1>Перед заполнением</h1>
      <Card>
        <p>
          Нажимая «Согласен», вы разрешаете клинике обрабатывать введённые данные, в том числе сведения о здоровье, для оформления документов и лечения. Письменное согласие вы подпишете в клинике.
        </p>
        <Button variant="primary" size="lg" block onClick={() => setAgreed(true)}>
          Согласен, заполнить
        </Button>
        <Button size="lg" block onClick={onBack}>
          Заполню в клинике
        </Button>
      </Card>
    </>
  );
}

function DataForm({ person, prep, onBack, onDone }: StepProps) {
  const { api } = useApp();
  // Набор полей фиксируем при открытии: он не должен меняться под руками.
  const [fields] = useState(() => ASK_ORDER.filter((f) => prep.data.includes(f) || f === 'email'));
  const [data, setData] = useState<Partial<Record<AskedField, string>>>({});
  const [tried, setTried] = useState(false);
  const send = useMutation({ mutationFn: () => api.submitData(person.id, data, true), onSuccess: () => onDone('Данные отправлены. Возьмите на приём паспорт, администратор их сверит') });
  const errorOf = (f: AskedField) => askedFieldError(f, data[f] ?? '', prep.minor);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!send.isPending && !fields.some(errorOf)) send.mutate();
  };
  const set = (f: AskedField, v: string) => setData((d) => ({ ...d, [f]: v }));
  return (
    <>
      <BackButton onClick={onBack}>Назад</BackButton>
      <h1>Данные для договора</h1>
      <p className={s.muted}>Пациент: {person.name} Спрашиваем только то, чего нет в карточке.</p>
      <Card>
        <form className={s.fields} noValidate onSubmit={submit}>
          {fields.map((f) =>
            f === 'sex' ? (
              <div key={f}>
                <Segmented
                  legend={prep.minor ? 'Пол ребёнка' : 'Пол'}
                  large
                  value={data.sex ?? ''}
                  onChange={(v) => set('sex', v)}
                  options={[
                    { value: 'Ж', label: 'Женский' },
                    { value: 'М', label: 'Мужской' },
                  ]}
                />
                {tried && errorOf('sex') && (
                  <span className={s.error} role="alert">
                    Выберите пол, он нужен для медкарты
                  </span>
                )}
              </div>
            ) : (
              <TextField
                key={f}
                label={(prep.minor && ASK[f].childTitle) || ASK[f].title}
                hint={ASK[f].hint}
                placeholder={f === 'passport' && prep.minor ? undefined : ASK[f].placeholder}
                inputMode={f === 'email' ? 'email' : isPassportField(f, prep.minor) ? 'numeric' : undefined}
                autoComplete={f === 'email' ? 'email' : 'off'}
                maxLength={300}
                value={data[f] ?? ''}
                onChange={(e) => set(f, isPassportField(f, prep.minor) ? maskPassport(e.target.value) : e.target.value)}
                error={tried ? errorOf(f) : undefined}
              />
            ),
          )}
          {send.error && <Problem error={send.error} />}
          <Button type="submit" variant="primary" size="lg" block disabled={send.isPending}>
            {send.isPending ? 'Отправляем…' : 'Отправить в клинику'}
          </Button>
        </form>
      </Card>
    </>
  );
}

const VALUES: { value: HealthAnswerValue; label: string }[] = [
  { value: 'no', label: 'Нет' },
  { value: 'yes', label: 'Да' },
  { value: 'unknown', label: 'Не знаю' },
];

function HealthForm({ person, prep, onBack, onDone }: StepProps) {
  const { api } = useApp();
  const questions = questionsFor(prep.sex);
  const [at, setAt] = useState(0);
  const [answers, setAnswers] = useState<HealthAnswers>({});
  const [tried, setTried] = useState(false);
  const send = useMutation({ mutationFn: (a: HealthAnswers) => api.submitHealth(person.id, a, true), onSuccess: () => onDone('Анкета отправлена, врач увидит её до приёма') });
  const q = questions[at];
  const answer = answers[q.id];
  const asksDetail = answer?.value === 'yes' && Boolean(q.detail);
  const last = at + 1 === questions.length;

  const go = (all: HealthAnswers) => {
    setTried(false);
    if (last) send.mutate(all);
    else setAt(at + 1);
  };
  const pick = (value: HealthAnswerValue) => {
    const all = { ...answers, [q.id]: { value, detail: value === 'yes' ? answer?.detail : undefined } };
    setAnswers(all);
    send.reset();
    if (value !== 'yes' || !q.detail) go(all);
  };
  return (
    <>
      <BackButton
        onClick={() => {
          setTried(false);
          if (at === 0) onBack();
          else setAt(at - 1);
        }}
      >
        {at === 0 ? 'Назад' : 'Предыдущий вопрос'}
      </BackButton>
      <div className={s.progress}>
        <span>
          Анкета здоровья, {person.name} Вопрос {at + 1} из {questions.length}
        </span>
        <progress max={questions.length} value={at + 1} aria-label="Анкета здоровья" />
      </div>
      <form
        className={s.question}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (answer?.detail?.trim()) go(answers);
        }}
      >
        <h1>{q.text}</h1>
        <div className={s.stack}>
          {VALUES.map((v) => (
            <button key={v.value} type="button" disabled={send.isPending} aria-pressed={answer?.value === v.value} className={answer?.value === v.value ? `${s.choice} ${s.on}` : s.choice} onClick={() => pick(v.value)}>
              {v.label}
            </button>
          ))}
        </div>
        {asksDetail && (
          <>
            <TextField
              key={q.id}
              label={q.detail}
              autoFocus
              maxLength={200}
              value={answer?.detail ?? ''}
              onChange={(e) => setAnswers({ ...answers, [q.id]: { value: 'yes', detail: e.target.value } })}
              error={tried && !answer?.detail?.trim() ? 'Напишите коротко или выберите «Не знаю»' : undefined}
            />
            <Button type="submit" variant="primary" size="lg" block disabled={send.isPending}>
              {last ? 'Отправить анкету' : 'Дальше'}
            </Button>
          </>
        )}
        {send.error && <Problem error={send.error} onRetry={() => send.mutate(answers)} />}
      </form>
    </>
  );
}
