import { useMutation } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import type { VisitPrep } from '../../domain/app';
import type { CabinetPerson } from '../../domain/cabinet';
import { type HealthAnswers, type HealthAnswerValue, questionsFor } from '../../domain/healthForm';
import { Button, Card, TextField } from '../../ui';
import { BackButton, Problem } from '../cabinet/shared';
import { useApp } from './client';
import s from './app.module.css';

interface StepProps {
  person: CabinetPerson;
  prep: VisitPrep;
  onBack: () => void;
  onDone: (text: string) => Promise<void>;
}

/** Анкета здоровья из дома. Вопросы те же, что в киоске. */
export function Health(props: StepProps) {
  return (
    <ConsentGate needed={props.prep.consent} onBack={props.onBack}>
      <HealthForm {...props} />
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
