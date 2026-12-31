/**
 * Сотрудники и пользователи (СОТ, АДМ-01). Сотрудник — человек в штате, пользователь — его личный вход.
 * Записи не удаляются: уволенный остаётся в истории визитов, а его вход блокируется.
 */
import { specialtyFor } from './services';
import type { Iso, RoleCode, Service } from './types';

/** Бухгалтер и руководитель — это роли входа. В штате они заводятся как «другая должность», если вообще в штате. */
export type Position = Exclude<RoleCode, 'accountant' | 'owner'> | 'other';

export const POSITION_LABEL: Record<Position, string> = {
  doctor: 'Врач',
  assistant: 'Ассистент',
  admin: 'Администратор',
  operator: 'Оператор КЦ',
  manager: 'Управляющий',
  other: 'Другая должность',
};

/** Для этих должностей работа идёт в системе, поэтому без личного входа сотрудник работает под чужим. */
export const NEEDS_LOGIN: Position[] = ['doctor', 'assistant', 'admin', 'operator', 'manager'];

export const SPECIALTIES = ['терапевт', 'ортопед', 'хирург', 'ортодонт', 'пародонтолог', 'гигиенист'];

/** Что роль открывает: управляющая должна понимать, что именно выдаёт. */
export const ROLE_ACCESS: Record<RoleCode, string> = {
  operator: 'запись, перенос и отмена, новые пациенты; без медданных, документов и кассы',
  admin: 'расписание и запись, карточки без медданных, касса',
  doctor: 'свои приёмы, медкарта, формула, планы лечения',
  assistant: 'просмотр приёмов и медкарты, материалы без цен, черновик графика',
  manager: 'запись и касса, финансы, закупочные цены, сотрудники, зарплата, прейскурант, график и табель, скидки и возвраты',
  accountant: 'зарплата: видит расчёт всех сотрудников и проверяет его после управляющего',
  owner: 'зарплата: видит расчёт всех сотрудников и утверждает его последним',
};

export const BIO_MAX = 300;

/** Аккредитацию проходят не реже раза в пять лет (ч. 3 ст. 69 закона 323-ФЗ). Первые аккредитации прошли в 2016 году. */
export const ACCREDITATION_YEARS = 5;
export const ACCREDITATION_FIRST_YEAR = 2016;

/** Известен только год, поэтому точный день окончания не показываем: весь последний год просим сверить дату по свидетельству. */
export function accreditationState(year: number | undefined, today: string): 'unknown' | 'ok' | 'ends' | 'expired' {
  if (!year) return 'unknown';
  const left = year + ACCREDITATION_YEARS - Number(today.slice(0, 4));
  return left > 0 ? 'ok' : left === 0 ? 'ends' : 'expired';
}

const HYGIENE_BY = ['терапевт', 'пародонтолог', 'гигиенист'];
/** Заготовка перечня для нового врача. Управляющая правит её под конкретного человека. */
export const suggestServices = (specialty: string, services: Service[]): string[] =>
  services.filter((x) => (specialtyFor(x) ? specialtyFor(x) === specialty : HYGIENE_BY.includes(specialty))).map((x) => x.id);

export interface EmployeeInput {
  lastName: string;
  firstName: string;
  middleName: string;
  position: Position;
  /** Название должности, если её нет в списке. */
  jobTitle?: string;
  phone: string;
  email?: string;
  /** Только для врача (АДМ-02): видны администратору при записи. */
  specialty?: string;
  practiceSince?: number;
  accreditationYear?: number;
  /** Услуги, на которые к врачу записывают. */
  serviceIds?: string[];
  bio?: string;
}

export interface StaffMember extends EmployeeInput {
  id: string;
  dismissedAt?: string;
  dismissReason?: string;
}

export interface AccessInput {
  login: string;
  roles: RoleCode[];
}

export interface UserAccount extends AccessInput {
  id: string;
  employeeId: string;
  blocked: boolean;
  blockReason?: string;
  /** Выдан временный пароль, сотрудник ещё не задал свой. */
  mustChangePassword: boolean;
  lastLoginAt?: Iso;
}

/** Строка истории по сотруднику: кто и когда менял данные и доступ. */
export interface StaffEvent {
  id: string;
  employeeId: string;
  at: Iso;
  who: string;
  text: string;
}

export const fullNameOf = (e: Pick<EmployeeInput, 'lastName' | 'firstName' | 'middleName'>) => [e.lastName, e.firstName, e.middleName].filter(Boolean).join(' ');
export const shortNameOf = (e: Pick<EmployeeInput, 'lastName' | 'firstName' | 'middleName'>) =>
  [e.lastName, ...[e.firstName, e.middleName].filter(Boolean).map((x) => `${x[0]}.`)].join(' ');
export const positionText = (e: Pick<EmployeeInput, 'position' | 'jobTitle' | 'specialty'>) =>
  e.position === 'other' ? (e.jobTitle ?? POSITION_LABEL.other) : e.position === 'doctor' && e.specialty ? `Врач, ${e.specialty}` : POSITION_LABEL[e.position];

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};
const latin = (s: string) => [...s.toLowerCase()].map((c) => TRANSLIT[c] ?? c).join('').replace(/[^a-z0-9-]/g, '');

/** Логин по фамилии и инициалу: «orlova.t». Занятый получает номер: «orlova.t2». */
export function suggestLogin(lastName: string, firstName: string, taken: string[]): string {
  if (!lastName.trim() || !firstName.trim()) return '';
  const base = `${latin(lastName)}.${latin(firstName[0])}`;
  const used = new Set(taken.map((x) => x.toLowerCase()));
  let login = base;
  for (let n = 2; used.has(login); n++) login = `${base}${n}`;
  return login;
}

export function loginError(login: string): string | null {
  return /^[a-z0-9][a-z0-9._-]{2,31}$/i.test(login) ? null : 'Логин: от 3 до 32 знаков, латинские буквы, цифры, точка, дефис.';
}

export const PASSWORD_MIN = 10;
/** Те же правила проверяет сервер (backend/src/modules/auth/passwords.ts). */
export function passwordProblem(next: string, login: string): string | null {
  if (next.length < PASSWORD_MIN) return `Пароль: не меньше ${PASSWORD_MIN} знаков.`;
  if (next.toLowerCase().includes(login.toLowerCase())) return 'Пароль не должен содержать логин.';
  if (new Set(next).size < 4) return 'Слишком простой пароль: используйте больше разных знаков.';
  return null;
}
