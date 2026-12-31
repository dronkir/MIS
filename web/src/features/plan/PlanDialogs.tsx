import { useState } from 'react';
import { api } from '../../data/api';
import { useOperationalMutation } from '../../data/queries';
import { emailError } from '../../domain/masks';
import { formatKop } from '../../domain/money';
import { formatDate, hhmm } from '../../domain/time';
import type { AppointmentView } from '../../data/contract';
import type { Employee, TreatmentPlan } from '../../domain/types';
import { Button, Callout, SelectField, TextField, useToast } from '../../ui';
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

/** Врач ушёл, заболел или пациент попросил другого. Меняется только тот, кто ведёт план: состав, цены и подписи остаются. */
export function TransferPlan({ plan, doctors, booked, onDone }: { plan: TreatmentPlan; doctors: Employee[]; booked: AppointmentView[]; onDone: () => void }) {
  const toast = useToast();
  const [doctorId, setDoctorId] = useState('');
  const [reason, setReason] = useState('');
  const transfer = useOperationalMutation(() => api.transferPlan(plan.id, doctorId, reason));
  const from = doctors.find((d) => d.id === plan.doctorId);
  const options = doctors.filter((d) => !d.dismissed && d.id !== plan.doctorId).sort((a, b) => a.shortName.localeCompare(b.shortName, 'ru'));
  const to = doctors.find((d) => d.id === doctorId);
  return (
    <form
      className={s.addForm}
      onSubmit={(e) => {
        e.preventDefault();
        transfer.mutate(undefined, {
          onSuccess: () => {
            toast.notify(`План № ${plan.number} теперь ведёт ${to?.shortName}.`);
            onDone();
          },
          onError: toast.fail,
        });
      }}
    >
      <span>
        План № {plan.number} «{plan.title}». Сейчас врач: {from?.shortName}
        {from?.dismissed && ' (больше не работает)'}
      </span>
      <SelectField label="Новый врач *" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
        <option value="">— выберите —</option>
        {options.map((d) => (
          <option key={d.id} value={d.id}>
            {d.shortName} · {d.specialty}
          </option>
        ))}
      </SelectField>
      {to && from && to.specialty !== from.specialty && <Callout tone="warn">У врачей разная специализация. Убедитесь, что новый врач оказывает услуги этого плана.</Callout>}
      <TextField label="Причина *" placeholder="Например: врач уволился" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
      <span className={s.muted}>Состав, цены и подписи пациента не меняются. Уже оказанные услуги и оплата за них остаются за прежним врачом.</span>
      {booked.length > 0 && (
        <Callout tone="warn" title="Записи к прежнему врачу не переносятся">
          {booked.map((a) => `${formatDate(a.start)} в ${hhmm(a.start)}`).join(', ')}. Перенесите их в расписании.
        </Callout>
      )}
      <div className={s.visitStep}>
        <Button type="submit" variant="primary" disabled={!doctorId || reason.trim().length < 3 || transfer.isPending}>
          Передать план
        </Button>
        <Button onClick={onDone}>Отмена</Button>
      </div>
    </form>
  );
}
