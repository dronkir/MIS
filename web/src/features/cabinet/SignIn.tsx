import { useMutation } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import type { CabinetInfo, CabinetPerson, CabinetSession } from '../../domain/cabinet';
import { checkBirthDate, phoneDigits, phoneError } from '../../domain/masks';
import { ageOn, clinicParts } from '../../domain/time';
import { Button, Card, MaskedDateField, PhoneField, TextField } from '../../ui';
import { BackButton, messageOf, Problem } from './shared';
import { useCabinet } from './client';
import s from './cabinet.module.css';

/** Вход: номер, код из SMS, затем пациент. Паролей нет. */
export function SignIn({ info, session, onDone, onSignOut }: { info: CabinetInfo; session: CabinetSession; onDone: () => Promise<void>; onSignOut: () => Promise<void> }) {
  const { api } = useCabinet();
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [sent, setSent] = useState<{ demoCode?: string; until: number } | null>(null);
  const [tried, setTried] = useState(false);
  const send = useMutation({
    mutationFn: () => api.sendCode(phone, consent),
    onSuccess: (r) => setSent({ demoCode: r.demoCode, until: Date.now() + r.resendInSec * 1000 }),
  });

  if (session.stage === 'phone') return <PersonForm today={clinicParts(info.now).date} title="Кого записываем?" onDone={onDone} onBack={onSignOut} backLabel="Другой номер" />;
  if (sent) {
    return (
      <CodeForm
        phone={phone}
        sent={sent}
        resending={send.isPending}
        resendError={send.error}
        onResend={() => send.mutate()}
        onBack={() => setSent(null)}
        onDone={onDone}
      />
    );
  }

  const phoneProblem = phoneError(phone) ?? (phoneDigits(phone).startsWith('9') ? null : 'Нужен мобильный номер: на него придёт код');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!phoneProblem && consent) send.mutate();
  };
  return (
    <Card className={s.form}>
      <h1>Запись на приём</h1>
      <p className={s.muted}>Войдите по номеру телефона, чтобы записаться, перенести или отменить визит.</p>
      <form className={s.fields} onSubmit={submit} noValidate>
        <PhoneField label="Мобильный телефон" value={phone} onValue={setPhone} autoComplete="tel" error={tried ? phoneProblem : undefined} />
        <label className={s.check}>
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>Согласен на обработку персональных данных, в том числе сведений о здоровье, которые укажу при записи</span>
        </label>
        {tried && !consent && (
          <span className={s.error} role="alert">
            Без согласия записать вас онлайн нельзя. Можно позвонить: {info.clinicPhone}
          </span>
        )}
        {send.error && <Problem error={send.error} />}
        <Button type="submit" variant="primary" size="lg" block disabled={send.isPending}>
          Получить код по SMS
        </Button>
      </form>
    </Card>
  );
}

function CodeForm({ phone, sent, resending, resendError, onResend, onBack, onDone }: {
  phone: string;
  sent: { demoCode?: string; until: number };
  resending: boolean;
  resendError: unknown;
  onResend: () => void;
  onBack: () => void;
  onDone: () => Promise<void>;
}) {
  const { api } = useCabinet();
  const [code, setCode] = useState('');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const wait = Math.max(0, Math.ceil((sent.until - now) / 1000));
  const verify = useMutation({ mutationFn: (value: string) => api.verifyCode(phone, value), onSuccess: onDone, onError: () => setCode('') });
  return (
    <Card className={s.form}>
      <BackButton onClick={onBack}>Изменить номер</BackButton>
      <h1>Код из SMS</h1>
      <p className={s.muted}>Отправили на {phone}</p>
      {sent.demoCode && <p className={s.demoCode}>SMS не уходит, код для проверки: {sent.demoCode}</p>}
      <form
        className={s.fields}
        onSubmit={(e) => {
          e.preventDefault();
          if (code.length === 4) verify.mutate(code);
        }}
      >
        <TextField
          label="Четыре цифры"
          className={s.code}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={4}
          autoFocus
          value={code}
          disabled={verify.isPending}
          error={verify.error && code === '' ? messageOf(verify.error) : undefined}
          onChange={(e) => {
            const value = e.target.value.replace(/\D/g, '').slice(0, 4);
            setCode(value);
            if (value.length === 4) verify.mutate(value);
          }}
        />
        <Button variant="ghost" size="lg" disabled={wait > 0 || resending} onClick={onResend}>
          {wait > 0 ? `Отправить ещё раз через ${wait} с` : 'Отправить код ещё раз'}
        </Button>
        {Boolean(resendError) && <Problem error={resendError} />}
      </form>
    </Card>
  );
}

/**
 * Пациент называет дату рождения. Есть карточка — открываем её, нет — просим ФИО.
 * Имён по номеру не показываем: номер мог сменить владельца, а визит к врачу — тайна.
 */
export function PersonForm({ today, title, onDone, onBack, backLabel = 'Назад' }: {
  today: string;
  title: string;
  onDone: (p: CabinetPerson) => Promise<void>;
  onBack: () => void;
  backLabel?: string;
}) {
  const { api } = useCabinet();
  const [birth, setBirth] = useState('');
  const [names, setNames] = useState({ lastName: '', firstName: '', middleName: '', representative: '' });
  const [reminders, setReminders] = useState(true);
  const [isNew, setIsNew] = useState(false);
  const [tried, setTried] = useState(false);
  const checked = checkBirthDate(birth, today);
  const iso = 'iso' in checked ? checked.iso : '';
  const child = Boolean(iso) && ageOn(iso, today) < 18;

  const find = useMutation({
    mutationFn: async () => {
      const { found } = await api.identify(iso);
      const next = found ? await api.session() : null;
      return next?.stage === 'ready' ? next.people.at(-1)! : null;
    },
    onSuccess: (p) => {
      setTried(false);
      if (p) return onDone(p);
      setIsNew(true);
    },
  });
  const add = useMutation({ mutationFn: () => api.addPerson({ ...names, representative: child ? names.representative : undefined, birthDate: iso, reminders }), onSuccess: onDone });
  const missing = !names.lastName.trim() || !names.firstName.trim() || (child && !names.representative.trim());
  const busy = find.isPending || add.isPending;

  const field = (key: keyof typeof names, label: string, extra: { required?: boolean; autoComplete?: string; hint?: string } = {}) => (
    <TextField
      label={label}
      hint={extra.hint}
      autoComplete={extra.autoComplete}
      maxLength={150}
      value={names[key]}
      onChange={(e) => setNames((n) => ({ ...n, [key]: e.target.value }))}
      error={tried && extra.required && !names[key].trim() ? 'Заполните это поле' : undefined}
    />
  );
  return (
    <Card className={s.form}>
      <BackButton onClick={onBack}>{backLabel}</BackButton>
      <h1>{title}</h1>
      <form
        className={s.fields}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (!iso || busy) return;
          if (!isNew) find.mutate();
          else if (!missing) add.mutate();
        }}
      >
        <MaskedDateField
          label="Дата рождения пациента"
          hint={isNew ? undefined : 'По ней найдём карточку, если вы у нас уже были'}
          autoComplete="bday"
          value={birth}
          onValue={(v) => {
            setBirth(v);
            // Другая дата — другой человек: карточку ищем заново.
            setIsNew(false);
          }}
          error={tried && 'error' in checked ? checked.error : undefined}
        />
        {isNew && (
          <>
            <p className={s.muted}>Карточки с этим телефоном и датой рождения нет. Заполните имя, и мы её заведём.</p>
            {field('lastName', 'Фамилия', { required: true, autoComplete: child ? 'off' : 'family-name' })}
            {field('firstName', 'Имя', { required: true, autoComplete: child ? 'off' : 'given-name' })}
            {field('middleName', 'Отчество, если есть', { autoComplete: child ? 'off' : 'additional-name' })}
            {child && field('representative', 'ФИО родителя или законного представителя', { required: true, hint: 'Он должен прийти на приём с ребёнком и взять паспорт' })}
            <label className={s.check}>
              <input type="checkbox" checked={reminders} onChange={(e) => setReminders(e.target.checked)} />
              <span>Присылать напоминания о визите по SMS</span>
            </label>
          </>
        )}
        {(find.error ?? add.error) && <Problem error={find.error ?? add.error} />}
        <Button type="submit" variant="primary" size="lg" block disabled={busy}>
          Продолжить
        </Button>
      </form>
    </Card>
  );
}
