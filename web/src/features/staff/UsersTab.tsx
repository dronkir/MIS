import { useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { IssuedPassword, StaffView } from '../../data/contract';
import { useStaffMutation } from '../../data/queries';
import { ROLE_LABEL } from '../../domain/permissions';
import { fullNameOf, positionText, suggestLogin, type AccessInput, type StaffMember, type UserAccount } from '../../domain/staff';
import { formatDate, hhmm } from '../../domain/time';
import { Badge, Button, Card, Modal, SelectField, Table, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';
import { ReasonModal } from '../shared/ReasonModal';
import { AccessFields } from './AccessFields';

export function UsersTab({ view, grantTo, onIssued }: { view: StaffView; grantTo?: string; onIssued: (p: IssuedPassword) => void }) {
  const toast = useToast();
  const { user } = useSession();
  const [adding, setAdding] = useState(Boolean(grantTo));
  const [editing, setEditing] = useState<UserAccount>();
  const [blocking, setBlocking] = useState<UserAccount>();
  const [resetting, setResetting] = useState<UserAccount>();
  const reset = useStaffMutation(api.resetPassword);
  const block = useStaffMutation((a: { id: string; blocked: boolean; reason?: string }) => api.setUserBlocked(a.id, a.blocked, a.reason));
  const employee = (u: UserAccount) => view.employees.find((e) => e.id === u.employeeId)!;
  const free = view.employees.filter((e) => !e.dismissedAt && !view.users.some((u) => u.employeeId === e.id));
  const rows = [...view.users].sort((a, b) => Number(a.blocked) - Number(b.blocked) || a.login.localeCompare(b.login));

  return (
    <>
      <div className={s.toolbar}>
        <span className={s.muted}>У каждого сотрудника один личный вход. Ролей может быть несколько.</span>
        <div className={s.toolbarEnd}>
          <Button
            variant="primary"
            disabled={adding || free.length === 0}
            onClick={() => {
              setEditing(undefined);
              setAdding(true);
            }}
          >
            + Пользователь
          </Button>
        </div>
      </div>
      {adding && <UserForm view={view} free={free} employeeId={grantTo} onIssued={onIssued} onDone={() => setAdding(false)} />}
      {editing && <UserForm key={editing.id} view={view} free={[]} account={editing} onIssued={onIssued} onDone={() => setEditing(undefined)} />}
      <Table caption="Пользователи системы">
        <thead>
          <tr>
            <th>Логин</th>
            <th>Сотрудник</th>
            <th>Роли</th>
            <th>Последний вход</th>
            <th>Состояние</th>
            <th>
              <span className="visually-hidden">Действия</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((u) => {
            const e = employee(u);
            return (
              <tr key={u.id} className={u.blocked ? s.cancelled : undefined}>
                <td>
                  <span className={s.strong}>{u.login}</span>
                </td>
                <td>
                  {fullNameOf(e)}
                  <span className={s.muted}>{positionText(e)}</span>
                </td>
                <td>{u.roles.map((r) => ROLE_LABEL[r]).join(', ')}</td>
                <td>{u.lastLoginAt ? `${formatDate(u.lastLoginAt)} ${hhmm(u.lastLoginAt)}` : 'ещё не входил'}</td>
                <td>
                  {u.blocked ? <Badge tone="danger">Заблокирован</Badge> : u.mustChangePassword ? <Badge tone="warn">Временный пароль</Badge> : <Badge tone="ok">Активен</Badge>}
                  {u.blockReason && <span className={s.muted}>{u.blockReason}</span>}
                </td>
                <td>
                  <div className={s.rowActions}>
                    {!e.dismissedAt && (
                      <>
                        <Button
                          aria-label={`Изменить: ${u.login}`}
                          onClick={() => {
                            setAdding(false);
                            setEditing(u);
                          }}
                        >
                          Изменить
                        </Button>
                        {!u.blocked && u.id !== user.userId && (
                          <Button variant="ghost" onClick={() => setResetting(u)} aria-label={`Сбросить пароль: ${u.login}`}>
                            Сбросить пароль
                          </Button>
                        )}
                        {u.blocked ? (
                          <Button
                            variant="ghost"
                            disabled={block.isPending}
                            aria-label={`Разблокировать: ${u.login}`}
                            onClick={() => block.mutate({ id: u.id, blocked: false }, { onSuccess: () => toast.notify('Вход разблокирован.'), onError: toast.fail })}
                          >
                            Разблокировать
                          </Button>
                        ) : (
                          u.id !== user.userId && (
                            <Button variant="danger" onClick={() => setBlocking(u)} aria-label={`Заблокировать: ${u.login}`}>
                              Заблокировать
                            </Button>
                          )
                        )}
                      </>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      {blocking && (
        <ReasonModal
          title={`Заблокировать ${blocking.login}?`}
          text="Сотрудник сразу выйдет из системы и не сможет войти. Его данные и история останутся."
          action="Заблокировать"
          onClose={() => setBlocking(undefined)}
          run={(reason) => block.mutateAsync({ id: blocking.id, blocked: true, reason })}
        />
      )}
      <Modal open={Boolean(resetting)} title={`Сбросить пароль ${resetting?.login}?`} onClose={() => setResetting(undefined)}>
        <p>Старый пароль перестанет работать. Вы получите временный и передадите его сотруднику.</p>
        <div className={s.formActions}>
          <Button
            variant="primary"
            disabled={reset.isPending}
            onClick={() =>
              reset.mutate(resetting!.id, {
                onSuccess: (p) => {
                  setResetting(undefined);
                  onIssued(p);
                },
                onError: toast.fail,
              })
            }
          >
            Сбросить
          </Button>
          <Button variant="ghost" onClick={() => setResetting(undefined)}>
            Отмена
          </Button>
        </div>
      </Modal>
    </>
  );
}

function UserForm({
  view,
  free,
  account,
  employeeId,
  onIssued,
  onDone,
}: {
  view: StaffView;
  free: StaffMember[];
  account?: UserAccount;
  employeeId?: string;
  onIssued: (p: IssuedPassword) => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const suggest = (id: string): AccessInput => {
    const e = view.employees.find((x) => x.id === id);
    return e ? { login: suggestLogin(e.lastName, e.firstName, view.users.map((u) => u.login)), roles: e.position === 'other' ? [] : [e.position] } : { login: '', roles: [] };
  };
  const [id, setId] = useState(account?.employeeId ?? employeeId ?? '');
  const [access, setAccess] = useState<AccessInput>(() => (account ? { login: account.login, roles: account.roles } : suggest(id)));
  const person = view.employees.find((e) => e.id === id);
  const save = useStaffMutation(async (a: AccessInput) => (account ? api.updateUser(account.id, a) : api.createUser(id, a)));

  const submit = () =>
    save.mutate(access, {
      onSuccess: (issued) => {
        if (issued) onIssued(issued);
        else toast.notify('Доступ изменён.');
        onDone();
      },
      onError: toast.fail,
    });

  return (
    <Card accent aria-labelledby="user-form">
      <h2 id="user-form">{account && person ? `Доступ: ${fullNameOf(person)}` : 'Новый пользователь'}</h2>
      {!account && (
        <div className={s.grid}>
          <SelectField
            label="Сотрудник *"
            value={id}
            onChange={(e) => {
              setId(e.target.value);
              setAccess(suggest(e.target.value));
            }}
            hint="В списке только те, у кого ещё нет входа. Нового человека добавьте на вкладке «Сотрудники»."
          >
            <option value="">— выберите —</option>
            {free.map((e) => (
              <option key={e.id} value={e.id}>
                {fullNameOf(e)}, {positionText(e)}
              </option>
            ))}
          </SelectField>
        </div>
      )}
      {person && <AccessFields value={access} position={person.position} onChange={setAccess} autoFocus={Boolean(account)} />}
      <div className={s.formActions}>
        <Button variant="primary" disabled={!person || !access.login.trim() || access.roles.length === 0 || save.isPending} onClick={submit}>
          {account ? 'Сохранить' : 'Создать вход'}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}
