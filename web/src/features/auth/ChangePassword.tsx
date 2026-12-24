import { useState, type FormEvent } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import { ApiError } from '../../data/contract';
import { PASSWORD_MIN } from '../../domain/staff';
import { Button, Callout, Card, Modal, TextField, useToast } from '../../ui';
import s from './auth.module.css';

function PasswordForm({ currentLabel, onDone, onCancel, cancelLabel }: { currentLabel: string; onDone: () => void; onCancel: () => void; cancelLabel: string }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const mismatch = repeat !== '' && repeat !== next;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await api.changePassword(current, next);
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Не удалось сменить пароль. Повторите.');
      setBusy(false);
    }
  };

  return (
    <form className={s.form} onSubmit={(e) => void submit(e)}>
      {error && (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      )}
      <TextField label={currentLabel} type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" autoFocus required />
      <TextField label="Новый пароль" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" hint={`Не меньше ${PASSWORD_MIN} знаков, без вашего логина.`} required />
      <TextField label="Новый пароль ещё раз" type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" error={mismatch && 'Пароли не совпадают.'} required />
      <div className={s.actions}>
        <Button type="submit" variant="primary" disabled={busy || !current || !next || repeat !== next}>
          Сохранить пароль
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {cancelLabel}
        </Button>
      </div>
    </form>
  );
}

/** СОТ-04: с временным паролем открыт только этот экран. */
export function ChangePasswordScreen({ onDone }: { onDone: () => void }) {
  const { user, signOut } = useSession();
  return (
    <main className={s.screen}>
      <div className={s.box}>
        <div className={s.logo}>МиниМис</div>
        <Card aria-labelledby="password-title">
          <h1 id="password-title">Задайте свой пароль</h1>
          <p>{user.name}, вы вошли с временным паролем. Задайте свой: его не будет знать никто, даже управляющая.</p>
          <PasswordForm currentLabel="Временный пароль" onDone={onDone} onCancel={() => void signOut()} cancelLabel="Выйти" />
        </Card>
      </div>
    </main>
  );
}

export function ChangePasswordModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  return (
    <Modal open={open} title="Сменить пароль" onClose={onClose}>
      <PasswordForm
        currentLabel="Текущий пароль"
        cancelLabel="Отмена"
        onCancel={onClose}
        onDone={() => {
          onClose();
          toast.notify('Пароль сменён. На других компьютерах вход закрыт.');
        }}
      />
    </Modal>
  );
}
