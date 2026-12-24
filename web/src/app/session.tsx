import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { setMockViewer } from '../data/mock/mockApi';
import { MANAGER_USER_ID } from '../data/mock/staffFixtures';
import { DEMO_NOW, DEMO_TODAY } from '../data/mock/fixtures';
import { ROLE_LABEL, ROLE_PERMISSIONS } from '../domain/permissions';
import type { Permission, RoleCode } from '../domain/types';

export interface SessionUser {
  role: RoleCode;
  name: string;
  /** Для врача — он сам, для ассистента — врач, с которым он работает в смене. */
  doctorId?: string;
  /** Учётная запись: свою нельзя заблокировать или лишить роли управляющего. */
  userId?: string;
  permissions: Permission[];
}

const DEMO_USERS: Record<RoleCode, Omit<SessionUser, 'permissions' | 'role'>> = {
  admin: { name: 'Администратор' },
  operator: { name: 'Мельникова Д. И.' },
  doctor: { name: 'Орлова Т. А.', doctorId: 'd-orlova' },
  assistant: { name: 'Ассистент (с Орловой Т. А.)', doctorId: 'd-orlova' },
  manager: { name: 'Управляющий', userId: MANAGER_USER_ID },
};

function buildUser(role: RoleCode): SessionUser {
  const user = { role, ...DEMO_USERS[role], permissions: ROLE_PERMISSIONS[role] };
  setMockViewer({ name: user.name, doctorId: user.doctorId, userId: user.userId, permissions: user.permissions });
  return user;
}

const STORAGE_KEY = 'minimis.demo.role';

/** sessionStorage может быть недоступен (песочница, приватный режим) — тогда роль просто не запоминается. */
const safeStorage = {
  get: (k: string) => {
    try {
      return sessionStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      sessionStorage.setItem(k, v);
    } catch {
      /* без запоминания */
    }
  },
};

interface SessionValue {
  user: SessionUser;
  can: (p: Permission) => boolean;
  switchRole: (r: RoleCode) => void;
  roleLabel: string;
  /** «Сегодня» клиники. В демо зафиксировано, чтобы данные макетов совпадали с экраном. */
  today: string;
  now: string;
}

const SessionCtx = createContext<SessionValue | null>(null);

/**
 * Демо-сессия: роль выбирается переключателем в меню. В бою пользователь и права
 * приходят из GET /auth/me, переключателя нет.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [user, setUser] = useState<SessionUser>(() => {
    const saved = safeStorage.get(STORAGE_KEY) as RoleCode | null;
    return buildUser(saved && saved in ROLE_PERMISSIONS ? saved : 'admin');
  });

  const switchRole = useCallback(
    (role: RoleCode) => {
      safeStorage.set(STORAGE_KEY, role);
      setUser(buildUser(role));
      // Данные, полученные под прежней ролью (например, текст медпредупреждений), не должны остаться в кэше.
      qc.clear();
    },
    [qc],
  );

  const value = useMemo<SessionValue>(
    () => ({
      user,
      can: (p) => user.permissions.includes(p),
      switchRole,
      roleLabel: ROLE_LABEL[user.role],
      today: DEMO_TODAY,
      now: DEMO_NOW,
    }),
    [user, switchRole],
  );
  return <SessionCtx.Provider value={value}>{children}</SessionCtx.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(SessionCtx);
  if (!v) throw new Error('useSession вне SessionProvider');
  return v;
}
