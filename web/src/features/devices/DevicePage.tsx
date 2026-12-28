import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from '../../data/api';
import { isLost } from '../../data/connection';
import { ApiError } from '../../data/contract';
import { useThisDevice } from '../../data/queries';
import { Button, Callout, Loading, TextField } from '../../ui';
import clinicLogo from '../../ui/clinic-logo.jpg';
import { BoardScreen } from '../board/BoardPage';
import s from './devices.module.css';

/**
 * Экран самого устройства: без входа сотрудника. Пока не подключено — ввод кода, потом сразу табло.
 * После отключения в разделе «Устройства» снова просит код.
 */
export function DevicePage() {
  const device = useThisDevice();
  if (device.data?.kind === 'board') return <BoardScreen device />;
  if (device.data) return <Message>Этот экран пока не поддерживается.</Message>;
  if (device.data === null) return <ConnectForm />;
  // Утром телевизор могут включить раньше сервера: ждём и подключаемся сами.
  if (device.error) return <Message>{isLost(device.error) ? 'Нет связи с сервером клиники. Табло откроется само, когда связь появится.' : (device.error as Error).message}</Message>;
  return <Loading what="Подключаюсь" />;
}

function Message({ children }: { children: string }) {
  return (
    <main className={s.connect} role="status">
      <img className={s.logo} src={clinicLogo} alt="Доступная стоматология" />
      <p>{children}</p>
    </main>
  );
}

function ConnectForm() {
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await api.connectDevice(code);
      await qc.invalidateQueries();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Не удалось подключиться. Повторите.');
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className={s.connect}>
      <img className={s.logo} src={clinicLogo} alt="Доступная стоматология" />
      <h1>Подключение экрана</h1>
      <p>Код выдаёт управляющая: раздел «Устройства», кнопка «+ Телевизор».</p>
      <form className={s.form} onSubmit={(e) => void submit(e)}>
        <TextField
          label="Код из шести цифр"
          className={s.codeField}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          inputMode="numeric"
          autoComplete="off"
          autoFocus
        />
        <Button type="submit" variant="primary" size="lg" block disabled={busy || code.length < 6}>
          Подключить
        </Button>
        {error && (
          <Callout tone="danger" role="alert">
            {error}
          </Callout>
        )}
      </form>
    </main>
  );
}
