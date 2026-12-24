import { useState, type FormEvent } from 'react';
import { api, DATA_SOURCE } from '../../data/api';
import { ApiError, type Me } from '../../data/contract';
import { DEMO_PASSWORD } from '../../data/mock/staffFixtures';
import { Button, Callout, Card, TextField } from '../../ui';
import s from './auth.module.css';

/** Вход сотрудника (НФ-06). Восстановления пароля нет: временный выдаёт управляющая (СОТ-04). */
export function LoginScreen({ expired, onDone }: { expired: boolean; onDone: (me: Me) => void }) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      onDone(await api.login(login, password));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Не удалось войти. Повторите.');
      setPassword('');
      setBusy(false);
    }
  };

  return (
    <main className={s.screen}>
      <div className={s.box}>
        <div className={s.logo}>МиниМис</div>
        <Card aria-labelledby="login-title">
          <h1 id="login-title">Вход</h1>
          {expired && !error && <Callout tone="info">Сеанс завершён. Войдите снова.</Callout>}
          {error && (
            <Callout tone="danger" role="alert">
              {error}
            </Callout>
          )}
          <form className={s.form} onSubmit={(e) => void submit(e)}>
            <TextField label="Логин" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus required />
            <TextField label="Пароль" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
            <Button type="submit" variant="primary" size="lg" block disabled={busy || !login.trim() || !password}>
              Войти
            </Button>
          </form>
          <p>Забыли пароль? Новый временный выдаст управляющая.</p>
        </Card>
        {DATA_SOURCE === 'demo' && (
          <Callout tone="neutral" title="Демо">
            Логины: gromova.v (управляющая), ivanova.a (администратор), melnikova.d (оператор), orlova.t (врач), belkina.yu (ассистент). Пароль у всех: {DEMO_PASSWORD}. Сотрудник, которого вы
            создали в разделе «Сотрудники», входит со своим временным паролем, пока страница не перезагружена.
          </Callout>
        )}
      </div>
    </main>
  );
}
