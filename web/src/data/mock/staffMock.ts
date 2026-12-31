/**
 * Демо-сервер сотрудников и пользователей. Правила доступа проверяются здесь, а не на экране.
 * Временный пароль показывается один раз. Демо помнит его в памяти вкладки, чтобы можно было войти под новым
 * сотрудником; на сервере лежит только хэш.
 */
import {
  ACCREDITATION_FIRST_YEAR,
  type AccessInput,
  BIO_MAX,
  type EmployeeInput,
  fullNameOf,
  loginError,
  passwordProblem,
  POSITION_LABEL,
  shortNameOf,
  SPECIALTIES,
  type StaffEvent,
  type StaffMember,
  type UserAccount,
} from '../../domain/staff';
import { phoneError } from '../../domain/masks';
import { ROLE_LABEL, ROLE_PERMISSIONS } from '../../domain/permissions';
import type { Employee, Permission } from '../../domain/types';
import { ApiError, type AuthApi, type Me, type StaffApi } from '../contract';
import { DEMO_NOW, DEMO_TODAY, services } from './fixtures';
import * as sx from './staffFixtures';

interface Ctx {
  require: (p: Permission) => void;
  audit: (action: string, details: string) => void;
  nextId: (prefix: string) => string;
  delay: <T>(v: T) => Promise<T>;
  who: () => string;
  viewerUserId: () => string | undefined;
  /** Что ещё числится за врачом: предстоящие визиты и пациенты в листе ожидания. */
  openWork: (doctorId: string) => { visits: number; waiting: number };
  /** Были ли у врача визиты, планы или смены: тогда он остаётся врачом в истории. */
  hasHistory: (doctorId: string) => boolean;
  /** Снимает смены уволенного с этой минуты. */
  endShifts: (employeeId: string) => void;
}

const invalid = (message: string) => new ApiError('VALIDATION', message);

/** Без похожих знаков (0/O, 1/l), чтобы пароль можно было продиктовать. 12 знаков: НФ-06 требует не меньше 10. */
function tempPassword(): string {
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  while (out.length < 12) {
    // Отбрасываем хвост диапазона, иначе первые знаки алфавита выпадали бы чаще.
    const [n] = crypto.getRandomValues(new Uint8Array(1));
    if (n < 256 - (256 % abc.length)) out += abc[n % abc.length];
  }
  return out;
}

export function createStaffMock({ require, audit, nextId, delay, who, viewerUserId, openWork, hasHistory, endShifts }: Ctx) {
  const db = structuredClone({ employees: sx.staffMembers, users: sx.userAccounts });
  const events: StaffEvent[] = [];
  const passwords = new Map(db.users.map((u) => [u.id, sx.DEMO_PASSWORD]));
  const attempts = new Map<string, { failed: number; lockedUntil?: number }>();
  const issue = (userId: string) => {
    const password = tempPassword();
    passwords.set(userId, password);
    attempts.delete(userId);
    return password;
  };

  const employeeById = (id: string): StaffMember => {
    const e = db.employees.find((x) => x.id === id);
    if (!e) throw new ApiError('NOT_FOUND', 'Сотрудник не найден.');
    return e;
  };
  const userById = (id: string): UserAccount => {
    const u = db.users.find((x) => x.id === id);
    if (!u) throw new ApiError('NOT_FOUND', 'Пользователь не найден.');
    return u;
  };
  const log = (employeeId: string, action: string, text: string) => {
    events.unshift({ id: nextId('se'), employeeId, at: DEMO_NOW, who: who(), text });
    audit(action, `${shortNameOf(employeeById(employeeId))}: ${text}`);
  };
  const assertWorking = (e: StaffMember) => {
    if (e.dismissedAt) throw new ApiError('DISMISSED', 'Сотрудник уволен. Сначала верните его в штат.');
  };

  const cleanEmployee = (input: EmployeeInput, selfId?: string): EmployeeInput => {
    const t = (v?: string) => v?.trim().replace(/\s+/g, ' ') ?? '';
    const lastName = t(input.lastName);
    const firstName = t(input.firstName);
    const middleName = t(input.middleName);
    if (!lastName || !firstName) throw invalid('Укажите фамилию и имя.');
    if (!(input.position in POSITION_LABEL)) throw invalid('Выберите должность.');
    const phoneProblem = phoneError(input.phone);
    if (phoneProblem) throw invalid(phoneProblem);
    const email = t(input.email);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw invalid('Проверьте адрес почты.');
    const jobTitle = t(input.jobTitle);
    if (input.position === 'other' && !jobTitle) throw invalid('Напишите название должности.');

    const same = (e: StaffMember) => fullNameOf(e).toLowerCase() === fullNameOf({ lastName, firstName, middleName }).toLowerCase() && e.phone === input.phone;
    const twin = db.employees.find((e) => e.id !== selfId && same(e));
    if (twin) throw new ApiError('DUPLICATE', twin.dismissedAt ? 'Этот человек уже есть среди уволенных: верните его в штат.' : 'Такой сотрудник уже есть.');

    const base: EmployeeInput = { lastName, firstName, middleName, position: input.position, phone: input.phone, email: email || undefined };
    if (input.position === 'other') return { ...base, jobTitle };
    if (input.position !== 'doctor') return base;
    if (!input.specialty || !SPECIALTIES.includes(input.specialty)) throw invalid('Выберите специализацию врача.');
    const year = Number(DEMO_TODAY.slice(0, 4));
    const since = input.practiceSince;
    if (since !== undefined && (!Number.isInteger(since) || since < year - 70 || since > year)) throw invalid('Проверьте год начала практики.');
    const accredited = input.accreditationYear;
    if (accredited !== undefined && (!Number.isInteger(accredited) || accredited < ACCREDITATION_FIRST_YEAR || accredited > year)) {
      throw invalid(`Год аккредитации: от ${ACCREDITATION_FIRST_YEAR} до ${year}.`);
    }
    const serviceIds = [...new Set(input.serviceIds ?? [])].sort();
    if (serviceIds.some((id) => !services.some((x) => x.id === id))) throw invalid('Услуги нет в прейскуранте. Обновите страницу.');
    const bio = t(input.bio);
    if (bio.length > BIO_MAX) throw invalid(`Описание врача: не больше ${BIO_MAX} знаков.`);
    return { ...base, specialty: input.specialty, practiceSince: since, accreditationYear: accredited, serviceIds, bio: bio || undefined };
  };

  const cleanAccess = (input: AccessInput, position: StaffMember['position'], selfId?: string): AccessInput => {
    const login = input.login.trim().toLowerCase();
    const problem = loginError(login);
    if (problem) throw invalid(problem);
    // Логин уволенного тоже занят: иначе его действия в журнале смешаются с действиями нового человека.
    if (db.users.some((u) => u.id !== selfId && u.login.toLowerCase() === login)) throw new ApiError('LOGIN_TAKEN', `Логин ${login} уже занят.`);
    const roles = [...new Set(input.roles)];
    if (roles.length === 0) throw invalid('Выберите хотя бы одну роль.');
    if (roles.some((r) => !(r in ROLE_LABEL))) throw invalid('Неизвестная роль.');
    if (roles.includes('doctor') && position !== 'doctor') throw invalid('Роль «Врач» можно дать только сотруднику с должностью «Врач».');
    return { login, roles };
  };
  const roleNames = (roles: AccessInput['roles']) => roles.map((r) => ROLE_LABEL[r]).join(', ');
  const insertUser = (employeeId: string, access: AccessInput) => {
    const id = nextId('u');
    db.users.push({ id, employeeId, ...access, blocked: false, mustChangePassword: true });
    log(employeeId, 'user.create', `создан вход ${access.login}, роли: ${roleNames(access.roles)}`);
    return { login: access.login, password: issue(id) };
  };

  const api: StaffApi = {
    async staff() {
      require('staff.manage');
      return delay(structuredClone({ employees: db.employees, users: db.users, events }));
    },

    async createEmployee(input, access) {
      require('staff.manage');
      const data = cleanEmployee(input);
      const rights = access && cleanAccess(access, data.position);
      const id = nextId('e');
      db.employees.push({ id, ...data });
      log(id, 'employee.create', 'сотрудник добавлен');
      return delay(rights ? insertUser(id, rights) : undefined);
    },

    async updateEmployee(id, input) {
      require('staff.manage');
      const e = employeeById(id);
      assertWorking(e);
      const data = cleanEmployee(input, id);
      if (e.position === 'doctor' && data.position !== 'doctor') {
        if (hasHistory(id)) throw new ApiError('HAS_HISTORY', 'У врача есть смены или приёмы: сменить должность нельзя.');
        if (db.users.some((u) => u.employeeId === id && u.roles.includes('doctor'))) throw invalid('Сначала снимите роль «Врач» на вкладке «Пользователи».');
      }
      const labels: [keyof EmployeeInput, string][] = [
        ['lastName', 'фамилия'], ['firstName', 'имя'], ['middleName', 'отчество'], ['position', 'должность'], ['jobTitle', 'название должности'],
        ['phone', 'телефон'], ['email', 'почта'], ['specialty', 'специализация'], ['practiceSince', 'начало практики'], ['accreditationYear', 'год аккредитации'], ['bio', 'описание'],
      ];
      const changed = labels.filter(([k]) => (e[k] ?? '') !== (data[k] ?? '')).map(([, l]) => l);
      const before = e.serviceIds ?? [];
      const after = data.serviceIds ?? [];
      const added = after.filter((x) => !before.includes(x)).length;
      const removed = before.filter((x) => !after.includes(x)).length;
      if (added + removed > 0) changed.push(`услуги (${[added && `добавлено ${added}`, removed && `убрано ${removed}`].filter(Boolean).join(', ')})`);
      db.employees[db.employees.indexOf(e)] = { id, ...data };
      if (changed.length > 0) log(id, 'employee.update', `изменено: ${changed.join(', ')}`);
      return delay(undefined);
    },

    async dismissEmployee(id, reason) {
      require('staff.manage');
      const e = employeeById(id);
      assertWorking(e);
      if (!reason.trim()) throw invalid('Укажите причину.');
      const account = db.users.find((u) => u.employeeId === id);
      if (account && account.id === viewerUserId()) throw new ApiError('SELF', 'Нельзя уволить самого себя.');
      if (e.position === 'doctor') {
        const { visits, waiting } = openWork(id);
        if (visits + waiting > 0) {
          const parts = [visits > 0 && `предстоящих визитов: ${visits}`, waiting > 0 && `в листе ожидания: ${waiting}`].filter(Boolean).join(', ');
          throw new ApiError('HAS_OPEN_WORK', `За врачом числятся пациенты (${parts}). Сначала перенесите их. Закрыть вход можно сразу, на вкладке «Пользователи».`);
        }
      }
      endShifts(id);
      e.dismissedAt = DEMO_TODAY;
      e.dismissReason = reason.trim();
      if (account && !account.blocked) {
        account.blocked = true;
        account.blockReason = 'Увольнение';
      }
      log(id, 'employee.dismiss', `уволен: ${e.dismissReason}${account ? '; вход заблокирован' : ''}`);
      return delay(undefined);
    },

    async rehireEmployee(id) {
      require('staff.manage');
      const e = employeeById(id);
      if (!e.dismissedAt) throw invalid('Сотрудник и так в штате.');
      e.dismissedAt = undefined;
      e.dismissReason = undefined;
      log(id, 'employee.rehire', 'возвращён в штат');
      return delay(undefined);
    },

    async createUser(employeeId, access) {
      require('staff.manage');
      const e = employeeById(employeeId);
      assertWorking(e);
      if (db.users.some((u) => u.employeeId === employeeId)) throw new ApiError('DUPLICATE', 'У сотрудника уже есть вход.');
      return delay(insertUser(employeeId, cleanAccess(access, e.position)));
    },

    async updateUser(id, access) {
      require('staff.manage');
      const u = userById(id);
      const e = employeeById(u.employeeId);
      assertWorking(e);
      const next = cleanAccess(access, e.position, id);
      if (id === viewerUserId() && !next.roles.includes('manager')) throw new ApiError('SELF', 'Нельзя снять роль управляющего с самого себя: раздел закроется, и вернуть её будет некому.');
      const changes = [
        next.login !== u.login && `логин ${u.login} → ${next.login}`,
        roleNames([...next.roles].sort()) !== roleNames([...u.roles].sort()) && `роли: ${roleNames(u.roles)} → ${roleNames(next.roles)}`,
      ].filter(Boolean);
      Object.assign(u, next);
      if (changes.length > 0) log(u.employeeId, 'user.update', changes.join('; '));
      return delay(undefined);
    },

    async resetPassword(id) {
      require('staff.manage');
      const u = userById(id);
      if (id === viewerUserId()) throw new ApiError('SELF', 'Свой пароль меняйте в меню, со вводом текущего.');
      if (u.blocked) throw invalid('Вход заблокирован. Сначала разблокируйте его.');
      u.mustChangePassword = true;
      log(u.employeeId, 'user.reset_password', 'пароль сброшен, выдан временный');
      return delay({ login: u.login, password: issue(id) });
    },

    async setUserBlocked(id, blocked, reason) {
      require('staff.manage');
      const u = userById(id);
      if (u.blocked === blocked) throw invalid(blocked ? 'Вход уже заблокирован.' : 'Вход не заблокирован.');
      if (blocked) {
        if (id === viewerUserId()) throw new ApiError('SELF', 'Нельзя заблокировать самого себя.');
        if (!reason?.trim()) throw invalid('Укажите причину.');
      } else assertWorking(employeeById(u.employeeId));
      u.blocked = blocked;
      u.blockReason = blocked ? reason!.trim() : undefined;
      log(u.employeeId, blocked ? 'user.block' : 'user.unblock', blocked ? `вход заблокирован: ${u.blockReason}` : 'вход разблокирован');
      return delay(undefined);
    },
  };

  const meOf = (u: UserAccount): Me => {
    const e = employeeById(u.employeeId);
    return {
      userId: u.id,
      name: shortNameOf(e),
      roles: u.roles,
      permissions: [...new Set(u.roles.flatMap((r) => ROLE_PERMISSIONS[r]))],
      doctorId: e.position === 'doctor' ? e.id : undefined,
      mustChangePassword: u.mustChangePassword,
    };
  };

  const auth: AuthApi = {
    async me() {
      const u = db.users.find((x) => x.id === viewerUserId());
      return delay(u ? meOf(u) : null);
    },
    async login(login, password) {
      const u = db.users.find((x) => x.login.toLowerCase() === login.trim().toLowerCase());
      const tries = (u && attempts.get(u.id)) ?? { failed: 0 };
      if (tries.lockedUntil && tries.lockedUntil > Date.now()) {
        throw new ApiError('LOGIN_LOCKED', 'Слишком много неверных попыток. Вход откроется в течение 15 минут.');
      }
      if (!u || passwords.get(u.id) !== password) {
        const failed = (tries.lockedUntil ? 0 : tries.failed) + 1;
        if (u) attempts.set(u.id, { failed, lockedUntil: failed >= 5 ? Date.now() + 15 * 60_000 : undefined });
        throw new ApiError('LOGIN_FAILED', 'Неверный логин или пароль.');
      }
      attempts.delete(u.id);
      if (u.blocked) throw new ApiError('LOGIN_BLOCKED', 'Вход закрыт. Обратитесь к управляющей.');
      u.lastLoginAt = DEMO_NOW;
      return delay(meOf(u));
    },
    async logout() {
      return delay(undefined);
    },
    async changePassword(current, next) {
      const u = userById(viewerUserId() ?? '');
      if (passwords.get(u.id) !== current) throw invalid('Текущий пароль неверный.');
      const problem = current === next ? 'Новый пароль должен отличаться от текущего.' : passwordProblem(next, u.login);
      if (problem) throw invalid(problem);
      passwords.set(u.id, next);
      u.mustChangePassword = false;
      return delay(undefined);
    },
  };

  /** Справочник врачей для записи и приёма: без телефонов и почты. Уволенные остаются, чтобы история не теряла имя. */
  const doctors = (): Employee[] =>
    db.employees
      .filter((e) => e.position === 'doctor')
      .map((e) => ({
        id: e.id,
        fullName: fullNameOf(e),
        shortName: shortNameOf(e),
        specialty: e.specialty ?? '',
        practiceSince: e.practiceSince,
        accreditationYear: e.accreditationYear,
        serviceIds: e.serviceIds ?? [],
        bio: e.bio,
        ...(e.dismissedAt && { dismissed: true }),
      }));

  return { api: { ...api, ...auth }, doctors, members: () => db.employees };
}
