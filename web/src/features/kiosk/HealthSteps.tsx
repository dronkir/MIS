import { useState } from 'react';
import { type HealthAnswers, type HealthAnswerValue, questionsFor } from '../../domain/healthForm';
import { Progress } from './DataSteps';
import { InputScreen } from './InputScreen';
import s from './kiosk.module.css';

const VALUES: { value: HealthAnswerValue; label: string }[] = [
  { value: 'no', label: 'Нет' },
  { value: 'yes', label: 'Да' },
  { value: 'unknown', label: 'Не знаю' },
];

/** Анкета здоровья: те же вопросы, что у врача, по одному на экран. */
export function HealthSteps({ sex, busy, error, onDone, onLeave }: { sex: 'М' | 'Ж' | ''; busy: boolean; error?: string; onDone: (a: HealthAnswers) => void; onLeave: () => void }) {
  const questions = questionsFor(sex);
  const [at, setAt] = useState(0);
  const [answers, setAnswers] = useState<HealthAnswers>({});
  const [detail, setDetail] = useState(false);
  const q = questions[at];

  const save = (value: HealthAnswerValue, text?: string) => {
    const all = { ...answers, [q.id]: { value, detail: text } };
    setAnswers(all);
    setDetail(false);
    if (at + 1 < questions.length) setAt(at + 1);
    else onDone(all);
  };

  return (
    <>
      <Progress at={at} of={questions.length} what="Анкета здоровья" />
      {error && (
        <p className={s.error} role="alert">
          {error}
        </p>
      )}
      {detail ? (
        <InputScreen
          key={`${q.id}-detail`}
          title={q.detail!}
          pad="ru"
          initial={answers[q.id]?.detail}
          check={(v) => (v ? undefined : 'Напишите коротко или вернитесь и выберите «Не знаю»')}
          onBack={() => setDetail(false)}
          onNext={(v) => save('yes', v)}
        />
      ) : (
        <div className={s.step}>
          <div className={s.ask}>
            <h1>{q.text}</h1>
          </div>
          <div className={s.choices}>
            {VALUES.map((v) => (
              <button
                key={v.value}
                type="button"
                disabled={busy}
                aria-pressed={answers[q.id]?.value === v.value}
                className={answers[q.id]?.value === v.value ? `${s.choice} ${s.on}` : s.choice}
                onClick={() => (v.value === 'yes' && q.detail ? setDetail(true) : save(v.value))}
              >
                {v.label}
              </button>
            ))}
          </div>
          {at > 0 && (
            <div className={s.actions}>
              <button type="button" className={s.second} onClick={() => setAt(at - 1)}>
                Назад
              </button>
            </div>
          )}
        </div>
      )}
      <button type="button" className={s.link} onClick={onLeave}>
        Заполню с врачом
      </button>
    </>
  );
}
