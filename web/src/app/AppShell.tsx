import { Suspense, useState } from 'react';
import { NavLink, Outlet } from 'react-router';
import { DATA_SOURCE } from '../data/api';
import { useClinicStatus, useRecalls, useWaitlist, useDiscountRequests, useFiscalProblems } from '../data/queries';
import { ROLE_LABEL } from '../domain/permissions';
import type { Permission, RoleCode } from '../domain/types';
import { ChangePasswordModal } from '../features/auth/ChangePassword';
import { Loading } from '../ui';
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
  { to: '/templates', label: 'Мои шаблоны', permission: 'encounter.edit', clinical: true },
  { to: '/finance', label: 'Финансы', permission: 'finance.manage' },
  { to: '/materials', label: 'Материалы', permission: 'materials.manage' },
  { to: '/staff', label: 'Сотрудники', permission: 'staff.manage' },
  { to: '/pricelist', label: 'Прейскурант', permission: 'pricelist.manage' },
  { to: '/roster', label: 'График и табель', permission: 'roster.edit' },
  { to: '/reports', label: 'Отчёты', permission: 'report.view' },
  { to: '/settings/reminders', label: 'Настройки', permission: 'settings.notifications' },
];

export function AppShell() {
  const { user, can, switchRole, signOut, roleLabel } = useSession();
  const [changing, setChanging] = useState(false);
  const status = useClinicStatus();
  const recalls = useRecalls();
  const waitlist = useWaitlist(can('appointment.create'));
  // Непробитые чеки видит кассир, запросы скидок — только управляющая.
  const problems = useFiscalProblems(can('payment.create')).data?.filter((p) => !p.inProgress).length ?? 0;
  const requests = useDiscountRequests(can('discount.approve')).data?.length ?? 0;
  const items = NAV.filter((i) => can(i.permission) && !(i.hideIf && can(i.hideIf)));

  return (
    <div className={s.shell}>
      <a href="#main" className={s.skip}>
        Перейти к содержимому
      </a>
      <nav aria-label="Разделы" className={s.nav}>
        <div className={s.logo}>МиниМис</div>
        <ul className={s.navList}>
          {items.map((i) => (
            <li key={i.label}>
              <NavLink to={i.to} className={({ isActive }) => (isActive ? `${s.navLink} ${s.active}` : s.navLink)}>
                {i.label}
                {i.badge === 'recalls' && (recalls.data?.length ?? 0) > 0 && (
                  <span className={s.navBadge} aria-label={`, задач: ${recalls.data!.length}`}>
                    {recalls.data!.length}
                  </span>
                )}
                {i.badge === 'cashbox' && problems + requests > 0 && (
                  <span className={s.navBadge} aria-label={`, требуют внимания: ${problems + requests}`}>
                    {problems + requests}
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
              Касса: {status.data.cashShift?.open ? `смена № ${status.data.cashShift.number} открыта` : 'смена закрыта'}
            </div>
          )}
          {status.data && (
            <div>
              Шлюз (SMS, Telegram):{' '}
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
        </div>
      </nav>
      <ChangePasswordModal open={changing} onClose={() => setChanging(false)} />
      <main id="main" className={s.main} tabIndex={-1}>
        <Suspense fallback={<Loading />}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  );
}
