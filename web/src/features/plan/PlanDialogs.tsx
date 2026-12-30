import { useState } from 'react';
import { api } from '../../data/api';
import { useOperationalMutation } from '../../data/queries';
import { emailError } from '../../domain/masks';
import { formatKop } from '../../domain/money';
import type { TreatmentPlan } from '../../domain/types';
import { Button, Callout, TextField, useToast } from '../../ui';
import s from './plan.module.css';

/** В смете сведения о здоровье, поэтому на почту она уходит только по просьбе пациента, и просьба попадает в журнал. */
export function SendPlan({ plan, email, hint, onDone }: { plan: TreatmentPlan; email?: string; hint?: string; onDone: () => void }) {
  const toast = useToast();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string>();
  const [asked, setAsked] = useState(false);
  const send = useOperationalMutation(() => api.sendPlan(plan.id, plan.version, hint ? undefined : typed));
  const total = plan.items.reduce((n, i) => n + i.priceKop, 0);
  return (
    <form
      className={s.addForm}
      onSubmit={(e) => {
        e.preventDefault();
        const problem = hint ? undefined : emailError(typed);
        setError(problem);
        if (problem) return;
        send.mutate(undefined, {
          onSuccess: () => {
            toast.notify('Смета отправлена пациенту на почту.');
            onDone();
          },
          onError: toast.fail,
        });
      }}
    >
      <span>
        План № {plan.number} «{plan.title}», услуг: {plan.items.length}, на {formatKop(total)}. Придёт файлом PDF, как при печати.
      </span>
      {!plan.agreedAt && <Callout tone="info">План ещё не подписан: в письме будет отмечено, что это предварительная смета.</Callout>}
      {hint ? (
        <span>
          Почта из карточки: <b>{email ?? hint}</b>
        </span>
      ) : (
        <TextField label="Почта пациента *" type="email" autoComplete="off" value={typed} error={error} hint="В карточке почты нет. Адрес сохранится в карточку." onChange={(e) => setTyped(e.target.value)} />
      )}
      <label>
        <input type="checkbox" checked={asked} onChange={(e) => setAsked(e.target.checked)} /> Пациент попросил прислать смету на почту и подтвердил адрес
      </label>
      <div className={s.visitStep}>
        <Button type="submit" variant="primary" disabled={!asked || send.isPending || (!hint && !typed.trim())}>
          Отправить
        </Button>
        <Button onClick={onDone}>Отмена</Button>
      </div>
    </form>
  );
}

export function SaveTemplate({ plan, onDone }: { plan: TreatmentPlan; onDone: () => void }) {
  const toast = useToast();
  const [title, setTitle] = useState('');
  const save = useOperationalMutation(() => api.savePlanTemplate(title, plan.id));
  return (
    <form
      className={s.addForm}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined, {
          onSuccess: () => {
            toast.notify('Шаблон сохранён. Он в блоке «Добавить услуги в план», виден только вам.');
            onDone();
          },
          onError: toast.fail,
        });
      }}
    >
      <TextField label="Название шаблона *" placeholder="Например: Пульпит моляра и коронка" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
      <span className={s.muted}>Сохранятся этапы и услуги. Номера зубов и цены не сохраняются: зубы выбираете заново, цена берётся из прейскуранта.</span>
      <div className={s.visitStep}>
        <Button type="submit" variant="primary" disabled={!title.trim() || save.isPending}>
          Сохранить шаблон
        </Button>
        <Button onClick={onDone}>Отмена</Button>
      </div>
    </form>
  );
}
