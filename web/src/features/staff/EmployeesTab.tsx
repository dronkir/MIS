import { useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { IssuedPassword, StaffView } from '../../data/contract';
import { useStaffMutation } from '../../data/queries';
import {
  BIO_MAX,
  fullNameOf,
  NEEDS_LOGIN,
  POSITION_LABEL,
  positionText,
  shortNameOf,
  SPECIALTIES,
  suggestLogin,
  type AccessInput,
  type EmployeeInput,
  type Position,
  type StaffMember,
} from '../../domain/staff';
import { formatDate, hhmm } from '../../domain/time';
import { Badge, Button, Callout, Card, Empty, PhoneField, SelectField, Table, TextArea, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';
import { ReasonModal } from '../shared/ReasonModal';
import { AccessFields } from './AccessFields';

export function EmployeesTab({ view, onIssued, onGrant }: { view: StaffView; onIssued: (p: IssuedPassword) => void; onGrant: (employeeId: string) => void }) {
  const toast = useToast();
  const { user } = useSession();
  const [q, setQ] = useState('');
  const [showDismissed, setShowDismissed] = useState(false);
  /** undefined — форма закрыта, 'new' — новый сотрудник. */
  const [form, setForm] = useState<string>();
  const [dismissing, setDismissing] = useState<StaffMember>();
  const dismiss = useStaffMutation((a: { id: string; reason: string }) => api.dismissEmployee(a.id, a.reason));
  const rehire = useStaffMutation(api.rehireEmployee);

  const account = (id: string) => view.users.find((u) => u.employeeId === id);
  const noLogin = view.employees.filter((e) => !e.dismissedAt && NEEDS_LOGIN.includes(e.position) && !account(e.id));
  const needle = q.trim().toLowerCase();
  const rows = view.employees
    .filter((e) => (showDismissed || !e.dismissedAt) && `${fullNameOf(e)} ${positionText(e)} ${e.phone}`.toLowerCase().includes(needle))
    .sort((a, b) => Number(Boolean(a.dismissedAt)) - Number(Boolean(b.dismissedAt)) || fullNameOf(a).localeCompare(fullNameOf(b), 'ru'));
  const editing = view.employees.find((e) => e.id === form);

  return (
    <>
      <div className={s.toolbar}>
        <TextField label="Поиск" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="ФИО, должность, телефон" />
        <label>
          <input type="checkbox" checked={showDismissed} onChange={(e) => setShowDismissed(e.target.checked)} /> Показать уволенных
        </label>
        <div className={s.toolbarEnd}>
          <Button variant="primary" onClick={() => setForm('new')} disabled={form === 'new'}>
            + Сотрудник
          </Button>
        </div>
      </div>
      {noLogin.length > 0 && (
        <Callout tone="warn" title="Нет своего входа">
          Если человек работает под чужим логином, журнал действий недостоверен: {noLogin.map(shortNameOf).join(', ')}
        </Callout>
      )}
      {form && <EmployeeForm key={form} view={view} employee={editing} onIssued={onIssued} onDone={() => setForm(undefined)} />}
      {rows.length === 0 ? (
        <Empty>Никого не нашли.</Empty>
      ) : (
        <Table caption="Сотрудники клиники">
          <thead>
            <tr>
              <th>Сотрудник</th>
              <th>Должность</th>
              <th>Телефон</th>
              <th>Вход в систему</th>
              <th>
                <span className="visually-hidden">Действия</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => {
              const u = account(e.id);
              return (
                <tr key={e.id} className={e.dismissedAt ? s.cancelled : undefined}>
                  <td>
                    <span className={s.strong}>{fullNameOf(e)}</span>
                    {e.dismissedAt && (
                      <span className={s.muted}>
                        уволен {formatDate(e.dismissedAt)}: {e.dismissReason}
                      </span>
                    )}
                  </td>
                  <td>{positionText(e)}</td>
                  <td>
                    {e.phone}
                    {e.email && <span className={s.muted}>{e.email}</span>}
                  </td>
                  <td>
                    {u ? (
                      <>
                        {u.login} {u.blocked && <Badge tone="danger">Заблокирован</Badge>}
                      </>
                    ) : e.dismissedAt ? (
                      '—'
                    ) : (
                      <Button variant="ghost" onClick={() => onGrant(e.id)} aria-label={`Выдать вход: ${shortNameOf(e)}`}>
                        Выдать вход
                      </Button>
                    )}
                  </td>
                  <td>
                    <div className={s.rowActions}>
                      {e.dismissedAt ? (
                        <Button
                          disabled={rehire.isPending}
                          aria-label={`Вернуть в штат: ${shortNameOf(e)}`}
                          onClick={() =>
                            rehire.mutate(e.id, {
                              onSuccess: () => toast.notify(u ? 'Сотрудник снова в штате. Вход остался заблокированным.' : 'Сотрудник снова в штате.'),
                              onError: toast.fail,
                            })
                          }
                        >
                          Вернуть в штат
                        </Button>
                      ) : (
                        <>
                          <Button onClick={() => setForm(e.id)} aria-label={`Изменить: ${shortNameOf(e)}`}>
                            Изменить
                          </Button>
                          {(!u || u.id !== user.userId) && (
                            <Button variant="ghost" onClick={() => setDismissing(e)} aria-label={`Уволить: ${shortNameOf(e)}`}>
                              Уволить
                            </Button>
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
      )}
      {dismissing && (
        <ReasonModal
          title={`Уволить: ${shortNameOf(dismissing)}?`}
          text={`Вход сразу закроется, история останется.${dismissing.position === 'doctor' ? ' Будущие смены врача снимутся.' : ''}`}
          action="Уволить"
          onClose={() => setDismissing(undefined)}
          run={(reason) => dismiss.mutateAsync({ id: dismissing.id, reason })}
        />
      )}
    </>
  );
}

function EmployeeForm({ view, employee, onIssued, onDone }: { view: StaffView; employee?: StaffMember; onIssued: (p: IssuedPassword) => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    lastName: employee?.lastName ?? '',
    firstName: employee?.firstName ?? '',
    middleName: employee?.middleName ?? '',
    position: employee?.position ?? ('' as Position | ''),
    jobTitle: employee?.jobTitle ?? '',
    phone: employee?.phone ?? '',
    email: employee?.email ?? '',
    specialty: employee?.specialty ?? '',
    practiceSince: employee?.practiceSince ? String(employee.practiceSince) : '',
    bio: employee?.bio ?? '',
  });
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const [withLogin, setWithLogin] = useState(false);
  /** Пока управляющая не правила логин и роли сама, они следуют за ФИО и должностью. */
  const [access, setAccess] = useState<AccessInput>();
  const suggested: AccessInput = {
    login: suggestLogin(f.lastName, f.firstName, view.users.map((u) => u.login)),
    roles: f.position && f.position !== 'other' ? [f.position] : [],
  };
  const currentAccess = access ?? suggested;
  const save = useStaffMutation(async (input: EmployeeInput) => (employee ? api.updateEmployee(employee.id, input) : api.createEmployee(input, withLogin ? currentAccess : undefined)));
  const events = employee ? view.events.filter((e) => e.employeeId === employee.id) : [];

  const submit = () => {
    if (!f.position) return;
    save.mutate(
      { ...f, position: f.position, practiceSince: f.practiceSince ? Number(f.practiceSince) : undefined },
      {
        onSuccess: (issued) => {
          toast.notify(employee ? 'Данные сотрудника сохранены.' : f.position === 'doctor' ? 'Врач добавлен. Чтобы к нему записывать, нужен график смен.' : 'Сотрудник добавлен.');
          if (issued) onIssued(issued);
          onDone();
        },
        onError: toast.fail,
      },
    );
  };

  return (
    <Card accent aria-labelledby="employee-form">
      <h2 id="employee-form">{employee ? fullNameOf(employee) : 'Новый сотрудник'}</h2>
      <div className={s.grid}>
        <TextField label="Фамилия *" value={f.lastName} onChange={(e) => set({ lastName: e.target.value })} autoComplete="off" autoFocus />
        <TextField label="Имя *" value={f.firstName} onChange={(e) => set({ firstName: e.target.value })} autoComplete="off" />
        <TextField label="Отчество" value={f.middleName} onChange={(e) => set({ middleName: e.target.value })} autoComplete="off" />
        <PhoneField label="Телефон *" value={f.phone} onValue={(phone) => set({ phone })} />
        <TextField label="Почта" type="email" value={f.email} onChange={(e) => set({ email: e.target.value })} autoComplete="off" />
        <SelectField
          label="Должность *"
          value={f.position}
          onChange={(e) => {
            const position = e.target.value as Position | '';
            set({ position });
            setAccess(undefined);
            if (!employee) setWithLogin(position !== '' && NEEDS_LOGIN.includes(position));
          }}
          hint={employee ? 'Права меняются отдельно, на вкладке «Пользователи».' : undefined}
        >
          <option value="">— выберите —</option>
          {(Object.keys(POSITION_LABEL) as Position[]).map((p) => (
            <option key={p} value={p}>
              {POSITION_LABEL[p]}
            </option>
          ))}
        </SelectField>
        {f.position === 'other' && <TextField label="Название должности *" value={f.jobTitle} onChange={(e) => set({ jobTitle: e.target.value })} />}
        {f.position === 'doctor' && (
          <>
            <SelectField label="Специализация *" value={f.specialty} onChange={(e) => set({ specialty: e.target.value })}>
              <option value="">— выберите —</option>
              {SPECIALTIES.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </SelectField>
            <TextField label="Год начала практики" type="number" value={f.practiceSince} onChange={(e) => set({ practiceSince: e.target.value })} hint="По нему считается стаж." />
          </>
        )}
      </div>
      {f.position === 'doctor' && (
        <TextArea label="Описание для администратора" rows={2} maxLength={BIO_MAX} value={f.bio} onChange={(e) => set({ bio: e.target.value })} hint={`${f.bio.length} из ${BIO_MAX}`} />
      )}
      {!employee && f.position && (
        <>
          <label>
            <input type="checkbox" checked={withLogin} onChange={(e) => setWithLogin(e.target.checked)} /> Создать вход в систему
          </label>
          {withLogin && <AccessFields value={currentAccess} position={f.position} onChange={setAccess} />}
        </>
      )}
      {events.length > 0 && (
        <details className={s.lots}>
          <summary>История изменений ({events.length})</summary>
          <ul className={s.list}>
            {events.map((e) => (
              <li key={e.id}>
                {formatDate(e.at)} {hhmm(e.at)}, {e.who}: {e.text}
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className={s.formActions}>
        <Button variant="primary" disabled={!f.lastName.trim() || !f.firstName.trim() || !f.phone || !f.position || save.isPending} onClick={submit}>
          {employee ? 'Сохранить' : 'Добавить'}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}
