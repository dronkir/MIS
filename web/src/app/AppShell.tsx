import { useQueryClient } from '@tanstack/react-query';
import { Suspense, useEffect, useRef, useState } from 'react';
import { NavLink, Outlet } from 'react-router';
import { DATA_SOURCE } from '../data/api';
import { useConnection } from '../data/connection';
import { setDemoOffline } from '../data/mock/demoNetwork';
import { useCancelRequests, useClinicStatus, useDiscountRequests, useFiscalProblems, useKioskCashbox, useToPay, useRecalls, useWaitlist } from '../data/queries';
import { ROLE_LABEL } from '../domain/permissions';
import { hhmm } from '../domain/time';
import type { Permission, RoleCode } from '../domain/types';
import { ChangePasswordModal } from '../features/auth/ChangePassword';
import { Button, Loading } from '../ui';
import { useSession } from './session';
import s from './AppShell.module.css';

interface NavItem {
  to: string;
  label: string;
  permission: Permission;
  /** Пункт только для рабочих мест врача и ассистента. */
  clinical?: boolean;
  badge?: 'recalls' | 'waitlist' | 'cashbox';
  /** Скрыть пункт, если у роли есть это право (у неё другой пункт на тот же экран). */
  hideIf?: Permission;
  /** Открывается отдельным окном: его переносят на второй экран. В демо данные живут в одной вкладке, там окно то же. */
  ownWindow?: boolean;
  /** Экран другой программы, который показываем только на демо-стенде. */
  demoOnly?: boolean;
}

const NAV: NavItem[] = [
  { to: '/my-day', label: 'Мои приёмы', permission: 'doctor.day', clinical: true },
  // Врач и ассистент видят журнал записи только для чтения: записывает и переносит администратор.
  { to: '/schedule', label: 'Журнал записи', permission: 'schedule.view', clinical: true, hideIf: 'appointment.create' },
  { to: '/schedule', label: 'Расписание', permission: 'appointment.create' },
  { to: '/patients', label: 'Пациенты', permission: 'patient.view' },
  { to: '/waitlist', label: 'Лист ожидания', permission: 'appointment.create', badge: 'waitlist' },
  { to: '/cashbox', label: 'Касса', permission: 'payment.create', badge: 'cashbox' },
  { to: '/recalls', label: 'Позвонить', permission: 'appointment.manage', badge: 'recalls' },
  { to: '/board', label: 'Табло в холле', permission: 'appointment.arrive', ownWindow: true },
  { to: '/kiosk', label: 'Киоск в холле', permission: 'appointment.arrive', demoOnly: true },
  { to: '/cabinet', label: 'Кабинет пациента (сайт)', permission: 'appointment.create', demoOnly: true },
  { to: '/app', label: 'Приложение пациента', permission: 'appointment.create', demoOnly: true },
  { to: '/finance', label: 'Финансы', permission: 'finance.manage' },
  { to: '/materials', label: 'Материалы', permission: 'materials.manage' },
  { to: '/payroll', label: 'Зарплата', permission: 'payroll.manage' },
  { to: '/staff', label: 'Сотрудники', permission: 'staff.manage' },
  // Меняет цены и состав управляющая, администратор и оператор смотрят.
  { to: '/pricelist', label: 'Услуги и цены', permission: 'appointment.create' },
  { to: '/roster', label: 'График и табель', permission: 'roster.edit' },
  { to: '/reports', label: 'Отчёты', permission: 'report.view' },
  { to: '/settings/devices', label: 'Устройства', permission: 'staff.manage' },
  { to: '/settings/reminders', label: 'Напоминания', permission: 'settings.notifications' },
];

/** Длинное меню управляющего делится на группы, короткому они ни к чему. */
const GROUPS: { title: string; paths: string[] }[] = [
  { title: 'Работа с пациентами', paths: ['/my-day', '/schedule', '/patients', '/waitlist', '/cashbox', '/recalls', '/board', '/kiosk', '/cabinet', '/app'] },
  { title: 'Учёт', paths: ['/finance', '/payroll', '/materials', '/reports'] },
  { title: 'Настройки', paths: ['/pricelist', '/staff', '/roster', '/settings/devices', '/settings/reminders'] },
];
const GROUP_FROM = 8;
const groupOf = (i: NavItem) => GROUPS.findIndex((g) => g.paths.includes(i.to));

/** Связь пропала: экран остаётся, но видно, на какое время данные. */
function ConnectionBanner() {
  const qc = useQueryClient();
  const { now } = useSession();
  const { online, lastOkAt } = useConnection();
  const wasOnline = useRef(online);
  useEffect(() => {
    // Связь вернулась: за время обрыва могло измениться всё.
    if (online && !wasOnline.current) void qc.invalidateQueries();
    wasOnline.current = online;
  }, [online, qc]);
  if (online) return null;
  return (
    <div className={s.connection} role="alert">
      <span>
        <b>Нет связи с сервером.</b> На экране данные на {hhmm(DATA_SOURCE === 'demo' ? now : lastOkAt)}. Записать, отметить визит или принять оплату можно будет, когда связь вернётся: проверяем сами.
      </span>
      <Button onClick={() => void qc.invalidateQueries()}>Повторить</Button>
    </div>
  );
}

export function AppShell() {
  const qc = useQueryClient();
  const { user, can, switchRole, signOut, roleLabel } = useSession();
  const [changing, setChanging] = useState(false);
  const status = useClinicStatus();
  const registers = status.data?.registers;
  const register = registers?.find((r) => r.current)?.name;
  const recalls = useRecalls(can('appointment.manage'));
  // Просьба отменить визит срочнее повторного: без неё в счётчике её не заметят до открытия раздела.
  const toCall = (recalls.data?.length ?? 0) + (useCancelRequests(can('appointment.manage')).data?.length ?? 0);
  const waitlist = useWaitlist(can('appointment.create'));
  // Непробитые чеки видит кассир, запросы скидок — только управляющая.
  const problems = useFiscalProblems(can('payment.create')).data?.filter((p) => !p.inProgress).length ?? 0;
  // Пациент ждёт в холле с наличными: ассистент узнаёт об этом из любого раздела.
  const withCash = useToPay(can('payment.create')).data?.filter((q) => q.kiosk === 'cash').length ?? 0;
  const doubts = useKioskCashbox(can('payment.create')).data?.doubts.length ?? 0;
  const requests = useDiscountRequests(can('discount.approve')).data?.length ?? 0;
  const allowed = NAV.filter((i) => can(i.permission) && !(i.hideIf && can(i.hideIf)) && !(i.demoOnly && DATA_SOURCE === 'api'));
  const grouped = allowed.length >= GROUP_FROM;
  const items = grouped ? [...allowed].sort((a, b) => groupOf(a) - groupOf(b)) : allowed;
  const startsGroup = (n: number) => grouped && (n === 0 || groupOf(items[n]!) !== groupOf(items[n - 1]!));
  const [demoOffline, setOffline] = useState(false);

  return (
    <div className={s.shell}>
      <a href="#main" className={s.skip}>
        Перейти к содержимому
      </a>
      <nav aria-label="Разделы" className={s.nav}>
        <div className={s.logo}>МиниМис</div>
        <ul className={s.navList}>
          {items.map((i, n) => (
            <li key={i.label}>
              {startsGroup(n) && <div className={s.navGroup}>{GROUPS[groupOf(i)]?.title}</div>}
              <NavLink to={i.to} target={i.ownWindow && DATA_SOURCE === 'api' ? '_blank' : undefined} className={({ isActive }) => (isActive ? `${s.navLink} ${s.active}` : s.navLink)}>
                {i.label}
                {i.badge === 'recalls' && toCall > 0 && (
                  <span className={s.navBadge} aria-label={`, задач: ${toCall}`}>
                    {toCall}
                  </span>
                )}
                {i.badge === 'cashbox' && problems + requests + withCash + doubts > 0 && (
                  <span className={s.navBadge} aria-label={`, требуют внимания: ${problems + requests + withCash + doubts}`}>
                    {problems + requests + withCash + doubts}
                  </span>
                )}
                {i.badge === 'waitlist' && (waitlist.data?.length ?? 0) > 0 && (
                  <span className={s.navBadge} aria-label={`, ждут записи: ${waitlist.data!.length}`}>
                    {waitlist.data!.length}
                  </span>
                )}
              </NavLink>
            </li>
          ))}
        </ul>
        <div className={s.navFooter}>
          <div className={s.who}>{user.name === roleLabel ? roleLabel : `${roleLabel}: ${user.name}`}</div>
          <div className={s.account}>
            <button type="button" onClick={() => setChanging(true)}>
              Сменить пароль
            </button>
            <button type="button" onClick={() => void signOut()}>
              Выйти
            </button>
          </div>
          {can('payment.create') && status.data && (
            <div>
              Касса{register && `, ${register.toLowerCase()}`}: {registers && !register ? 'не выбрана' : status.data.cashShift?.open ? `смена № ${status.data.cashShift.number} открыта` : 'смена закрыта'}
            </div>
          )}
          {status.data && (
            <div>
              Шлюз SMS:{' '}
              <span className={status.data.gatewayOnline ? s.online : s.offline}>{status.data.gatewayOnline ? 'на связи' : 'нет связи'}</span>
            </div>
          )}
          {DATA_SOURCE === 'demo' && (
            <label className={s.roleSwitch}>
              Демо: роль
              <select value={user.role} onChange={(e) => switchRole(e.target.value as RoleCode)}>
                {(Object.keys(ROLE_LABEL) as RoleCode[]).map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {DATA_SOURCE === 'demo' && (
            <label className={s.demoCheck}>
              <input
                type="checkbox"
                checked={demoOffline}
                onChange={(e) => {
                  setOffline(e.target.checked);
                  setDemoOffline(e.target.checked);
                  void qc.invalidateQueries();
                }}
              />
              Демо: нет связи
            </label>
          )}
        </div>
      </nav>
      <ChangePasswordModal open={changing} onClose={() => setChanging(false)} />
      <main id="main" className={s.main} tabIndex={-1}>
        <ConnectionBanner />
        <Suspense fallback={<Loading />}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  );
}
