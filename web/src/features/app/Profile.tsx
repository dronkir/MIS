import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { CabinetPerson } from '../../domain/cabinet';
import { Button, Card, Modal } from '../../ui';
import { Problem } from '../cabinet/shared';
import { APP_SCOPE, useApp } from './client';
import { PinSetup } from './Pin';
import s from './app.module.css';

export function Profile({ phone, people, onData, onAdd, onSignOut, onDeleted }: { phone: string; people: CabinetPerson[]; onData: (p: CabinetPerson) => void; onAdd: () => void; onSignOut: () => Promise<void>; onDeleted: () => Promise<void> }) {
  const { api, device } = useApp();
  const [face, setFace] = useState<'none' | 'off' | 'on'>('none');
  const [changing, setChanging] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const signOut = useMutation({ mutationFn: onSignOut });
  const remove = useMutation({ mutationFn: () => api.deleteAccess(), onSuccess: onDeleted });
  useEffect(() => void device.biometrics().then(setFace), [device]);

  if (changing) {
    const close = () => {
      setChanging(false);
      void device.biometrics().then(setFace);
    };
    return <PinSetup onDone={close} onCancel={close} />;
  }
  return (
    <>
      <h1>Профиль</h1>
      <p className={s.muted}>Вход по номеру {phone}</p>
      <Card aria-labelledby="data">
        <h2 id="data">Личные данные</h2>
        {people.map((p) => (
          <button key={p.id} type="button" className={s.row} onClick={() => onData(p)}>
            <b>{p.name}</b>
            <small>Паспорт, адрес, почта, анкета здоровья</small>
          </button>
        ))}
      </Card>
      <Card aria-labelledby="people">
        <h2 id="people">Кого вы записываете</h2>
        <p className={s.muted}>Напоминаем о визите уведомлением на телефон, а если оно не дойдёт, по SMS.</p>
        <ul className={s.prep}>
          {people.map((p) => (
            <PersonRow key={p.id} person={p} />
          ))}
        </ul>
        <Button size="lg" block onClick={onAdd}>
          Добавить ребёнка или близкого
        </Button>
      </Card>
      <Card aria-labelledby="entry">
        <h2 id="entry">Вход в приложение</h2>
        {face !== 'none' && (
          <label className={s.toggle}>
            <span>По лицу или отпечатку</span>
            <input
              type="checkbox"
              role="switch"
              checked={face === 'on'}
              onChange={(e) => {
                const on = e.target.checked;
                void device.setBiometrics(on).then(() => setFace(on ? 'on' : 'off'));
              }}
            />
          </label>
        )}
        <Button size="lg" block onClick={() => setChanging(true)}>
          Сменить код
        </Button>
        {signOut.error && <Problem error={signOut.error} />}
        <Button size="lg" block disabled={signOut.isPending} onClick={() => signOut.mutate()}>
          Выйти
        </Button>
      </Card>
      <Button variant="ghost" size="lg" onClick={() => setDeleting(true)}>
        Удалить аккаунт
      </Button>
      <Modal open={deleting} title="Удалить аккаунт?" onClose={() => setDeleting(false)}>
        <p>Вход закроется на всех ваших устройствах. Предстоящие записи останутся в силе: если не придёте, сначала отмените их.</p>
        <p>Медицинскую карту клиника обязана хранить по закону, она не удалится.</p>
        {remove.error && <Problem error={remove.error} />}
        <div className={s.stack}>
          <Button variant="danger" size="lg" block disabled={remove.isPending} onClick={() => remove.mutate()}>
            Удалить аккаунт
          </Button>
          <Button size="lg" block onClick={() => setDeleting(false)}>
            Оставить
          </Button>
        </div>
      </Modal>
    </>
  );
}

function PersonRow({ person }: { person: CabinetPerson }) {
  const { api } = useApp();
  const qc = useQueryClient();
  const on = useQuery({ queryKey: [APP_SCOPE, 'reminders', person.id], queryFn: () => api.reminders(person.id) });
  const set = useMutation({ mutationFn: (value: boolean) => api.setReminders(person.id, value), onSettled: () => qc.invalidateQueries() });
  const error = set.error ?? on.error;
  return (
    <li>
      <label className={s.toggle}>
        <span>
          {person.name}
          <small>{person.child ? 'Ребёнок. ' : ''}Напоминать о визитах</small>
        </span>
        <input type="checkbox" role="switch" aria-label={`Напоминать о визитах: ${person.name}`} disabled={on.data === undefined || set.isPending} checked={set.isPending ? set.variables : Boolean(on.data)} onChange={(e) => set.mutate(e.target.checked)} />
      </label>
      {error && <Problem error={error} />}
    </li>
  );
}
