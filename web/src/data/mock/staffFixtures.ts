/** Демо-данные сотрудников. Люди, телефоны и логины вымышлены. Врачи берутся из общего справочника. */
import type { Position, StaffMember, UserAccount } from '../../domain/staff';
import { clinicIso } from '../../domain/time';
import type { RoleCode } from '../../domain/types';
import { suggestServices } from '../../domain/staff';
import { employees, services } from './fixtures';

const at = (date: string, h: number, m = 0) => clinicIso(date, h * 60 + m);

const person = (id: string, fio: string, position: Position, phone: string, rest: Partial<StaffMember> = {}): StaffMember => {
  const [lastName, firstName, middleName] = fio.split(' ');
  return { id, lastName, firstName, middleName, position, phone, ...rest };
};

/** Кто что оказывает в клинике, пока не подтверждено: перечни демонстрационные. Жукова имплантацию не ведёт. */
const NOT_BY: Record<string, string[]> = { 'd-zhukova': ['k-18', 'k-19'] };
const ACCREDITED: Record<string, number> = { 'd-orlova': 2023, 'd-belov': 2022, 'd-zhukova': 2024 };

export const staffMembers: StaffMember[] = [
  person('e-gromova', 'Громова Вера Николаевна', 'manager', '+7 900 000-55-01'),
  person('e-ivanova', 'Иванова Анна Сергеевна', 'admin', '+7 900 000-55-02'),
  person('e-melnikova', 'Мельникова Дарья Игоревна', 'operator', '+7 900 000-55-07'),
  ...employees.map((d, i) =>
    person(d.id, d.fullName, 'doctor', `+7 900 000-55-1${i}`, { specialty: d.specialty, practiceSince: d.practiceSince, bio: d.bio,
      accreditationYear: ACCREDITED[d.id],
      serviceIds: suggestServices(d.specialty, services).filter((id) => !NOT_BY[d.id]?.includes(id)),
    }),
  ),
  person('e-belkina', 'Белкина Юлия Олеговна', 'assistant', '+7 900 000-55-03'),
  person('e-sorokin', 'Сорокин Антон Петрович', 'assistant', '+7 900 000-55-04'),
  person('e-lapina', 'Лапина Галина Ивановна', 'other', '+7 900 000-55-05', { jobTitle: 'Санитарка' }),
  person('e-sokolova', 'Соколова Марина Павловна', 'other', '+7 900 000-55-08', { jobTitle: 'Бухгалтер' }),
  person('e-voronov', 'Воронов Игорь Львович', 'other', '+7 900 000-55-09', { jobTitle: 'Руководитель' }),
  person('e-rybakov', 'Рыбаков Олег Денисович', 'admin', '+7 900 000-55-06', { dismissedAt: '2027-01-29', dismissReason: 'По собственному желанию' }),
];

const user = (id: string, employeeId: string, login: string, roles: RoleCode[], lastLoginAt?: string, rest: Partial<UserAccount> = {}): UserAccount => ({
  id,
  employeeId,
  login,
  roles,
  blocked: false,
  mustChangePassword: false,
  lastLoginAt,
  ...rest,
});

export const MANAGER_USER_ID = 'u-gromova';

/** Пароль всех заранее заведённых входов демо. Созданным в разделе «Сотрудники» выдаётся временный. */
export const DEMO_PASSWORD = 'minimis-demo';

/** У ассистента Сорокина входа нет намеренно: на этом примере видно предупреждение о работе под чужим логином. */
export const userAccounts: UserAccount[] = [
  user(MANAGER_USER_ID, 'e-gromova', 'gromova.v', ['manager'], at('2027-02-08', 9, 5)),
  user('u-ivanova', 'e-ivanova', 'ivanova.a', ['admin'], at('2027-02-08', 8, 40)),
  user('u-melnikova', 'e-melnikova', 'melnikova.d', ['operator'], at('2027-02-08', 8, 58)),
  user('u-orlova', 'd-orlova', 'orlova.t', ['doctor'], at('2027-02-08', 8, 52)),
  user('u-belov', 'd-belov', 'belov.s', ['doctor'], at('2027-02-06', 15, 48)),
  user('u-zhukova', 'd-zhukova', 'zhukova.m', ['doctor'], at('2027-02-08', 8, 55)),
  user('u-novikov', 'd-novikov', 'novikov.d', ['doctor'], undefined, { mustChangePassword: true }),
  user('u-belkina', 'e-belkina', 'belkina.yu', ['assistant'], at('2027-02-08', 8, 45)),
  user('u-sokolova', 'e-sokolova', 'sokolova.m', ['accountant'], at('2027-02-05', 11, 20)),
  user('u-voronov', 'e-voronov', 'voronov.i', ['owner'], at('2027-02-05', 19, 2)),
  user('u-rybakov', 'e-rybakov', 'rybakov.o', ['admin'], at('2027-01-29', 18, 10), { blocked: true, blockReason: 'Увольнение' }),
];
