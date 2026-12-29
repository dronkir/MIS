import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, DATA_SOURCE } from '../data/api';
import type { Me } from '../data/contract';
import { onSessionLost } from '../data/http/client';
import { DEMO_NOW, DEMO_TODAY } from '../data/mock/fixtures';
import { setMockViewer } from '../data/mock/mockApi';
import { ASSISTED_DOCTOR_ID, MANAGER_USER_ID } from '../data/mock/staffFixtures';
import { ROLE_LABEL, ROLE_PERMISSIONS } from '../domain/permissions';
import { flushDrafts, hasUnsavedDrafts } from '../data/visitDraft';
import { clinicIso, clinicParts } from '../domain/time';
import type { Permission, RoleCode } from '../domain/types';
import { ChangePasswordScreen } from '../features/auth/ChangePassword';
import { LoginScreen } from '../features/auth/LoginScreen';
import { ErrorState, Loading } from '../ui';

export type SessionUser = Me & {
  /** Основная роль: для переключателя демо. Права проверяйте через can(). */
  role: RoleCode;
};

/** Входы из раздела «Сотрудники», которыми пользуется переключатель «Демо: роль». */
const DEMO_USERS: Record<RoleCode, Pick<Me, 'userId' | 'name' | 'doctorId'>> = {
  admin: { userId: 'u-ivanova', name: 'Администратор' },
  operator: { userId: 'u-melnikova', name: 'Мельникова Д. И.' },
  doctor: { userId: 'u-orlova', name: 'Орлова Т. А.', doctorId: 'd-orlova' },
  assistant: { userId: 'u-belkina', name: 'Ассистент (с Орловой Т. А.)', doctorId: ASSISTED_DOCTOR_ID },
  manager: { userId: MANAGER_USER_ID, name: 'Управляющий' },
  accountant: { userId: 'u-sokolova', name: 'Соколова М. П.' },
  owner: { userId: 'u-voronov', name: 'Воронов И. Л.' },
};
const demoMe = (role: RoleCode): Me => ({ ...DEMO_USERS[role], roles: [role], permissions: ROLE_PERMISSIONS[role], mustChangePassword: false });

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
  /** Только демо. */
  switchRole: (r: RoleCode) => void;
  signOut: () => Promise<void>;
  roleLabel: string;
  /** «Сегодня» клиники. В демо зафиксировано, чтобы данные макетов совпадали с экраном. */
  today: string;
  now: string;
}

const SessionCtx = createContext<SessionValue | null>(null);

/** Как часто спрашивать сервер, жива ли сессия: автовыход должен закрыть и экран, который сам не обновляется. */
const CHECK_MS = 30_000;

function clinicNow() {
  const p = clinicParts(new Date().toISOString());
  return { today: p.date, now: clinicIso(p.date, p.minuteOfDay) };
}

/**
 * Кто работает за экраном. На сервере — cookie и GET /auth/me. В демо сразу открыта роль
 * из переключателя; «Выйти» показывает настоящий экран входа.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  /** undefined — ещё не знаем, null — вход не выполнен. */
  const [me, setMe] = useState<Me | null | undefined>(() => {
    if (DATA_SOURCE === 'api') return undefined;
    const saved = safeStorage.get(STORAGE_KEY) as RoleCode | null;
    const start = demoMe(saved && saved in ROLE_PERMISSIONS ? saved : 'admin');
    setMockViewer(start);
    return start;
  });
  const [expired, setExpired] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const [clock, setClock] = useState(() => (DATA_SOURCE === 'demo' ? { today: DEMO_TODAY, now: DEMO_NOW } : clinicNow()));
  const known = useRef(me);
  known.current = me;

  const apply = useCallback(
    (next: Me | null, reason?: 'expired') => {
      if (DATA_SOURCE === 'demo') setMockViewer(next ?? { name: '', permissions: [] });
      setMe(next);
      setExpired(reason === 'expired');
      // Данные, полученные прежним пользователем (например, текст медпредупреждений), не должны остаться в кэше.
      qc.clear();
    },
    [qc],
  );

  useEffect(() => {
    if (DATA_SOURCE !== 'api') return;
    onSessionLost(() => known.current && apply(null, 'expired'));
    const check = async () => {
      try {
        const next = await api.me();
        setFailure(undefined);
        setClock(clinicNow());
        const prev = known.current;
        if (next === null) {
          if (prev === undefined) setMe(null);
        } else if (prev?.userId !== next.userId) apply(next);
        else if (JSON.stringify(prev) !== JSON.stringify(next)) setMe(next);
      } catch (e) {
        // Пропала сеть: уже открытый экран не закрываем, введённое не теряем.
        if (known.current === undefined) setFailure(e);
      }
    };
    void check();
    const timer = setInterval(() => void check(), CHECK_MS);
    return () => clearInterval(timer);
  }, [apply]);

  const value = useMemo<SessionValue | null>(() => {
    if (!me) return null;
    return {
      user: { ...me, role: me.roles[0]! },
      can: (p) => me.permissions.includes(p),
      switchRole: (role) => {
        const go = () => {
          safeStorage.set(STORAGE_KEY, role);
          apply(demoMe(role));
        };
        // Дневник сохраняется от имени того, кто его писал, поэтому до смены роли.
        if (hasUnsavedDrafts()) void flushDrafts().then(go);
        else go();
      },
      signOut: async () => {
        await flushDrafts();
        await api.logout().catch(() => undefined);
        apply(null);
      },
      roleLabel: me.roles.map((r) => ROLE_LABEL[r]).join(', '),
      ...clock,
    };
  }, [me, clock, apply]);

  if (me === undefined) return failure ? <ErrorState error={failure} onRetry={() => window.location.reload()} /> : <Loading />;
  if (!value || !me) return <LoginScreen expired={expired} onDone={apply} />;
  return (
    <SessionCtx.Provider value={value}>
      {me.mustChangePassword ? <ChangePasswordScreen onDone={() => apply({ ...me, mustChangePassword: false })} /> : children}
    </SessionCtx.Provider>
  );
}

export function useSession(): SessionValue {
  const v = useContext(SessionCtx);
  if (!v) throw new Error('useSession вне SessionProvider');
  return v;
}
