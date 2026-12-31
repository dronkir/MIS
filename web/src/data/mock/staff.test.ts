import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import { suggestLogin, type EmployeeInput } from '../../domain/staff';
import type { RoleCode } from '../../domain/types';
import type { MiniMisApi } from '../contract';

let api: MiniMisApi;
let as: (role: RoleCode) => void;

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  as = (role) => m.setMockViewer({ name: role, userId: role === 'manager' ? 'u-gromova' : undefined, permissions: ROLE_PERMISSIONS[role] });
  as('manager');
});

const person = (p: Partial<EmployeeInput> = {}): EmployeeInput => ({ lastName: 'Щукина', firstName: 'Юлия', middleName: '', position: 'admin', phone: '+7 900 000-66-01', ...p });
const doctor = (p: Partial<EmployeeInput> = {}) => person({ position: 'doctor', specialty: 'терапевт', ...p });
const find = async (lastName: string) => (await api.staff()).employees.find((e) => e.lastName === lastName)!;
const userOf = async (employeeId: string) => (await api.staff()).users.find((u) => u.employeeId === employeeId);

describe('Права на раздел «Сотрудники»', () => {
  it.each(['admin', 'doctor', 'assistant'] as const)('%s не видит и не меняет сотрудников и входы', async (role) => {
    as(role);
    const denied = { code: 'PERMISSION_DENIED' };
    await expect(api.staff()).rejects.toMatchObject(denied);
    await expect(api.createEmployee(person())).rejects.toMatchObject(denied);
    await expect(api.updateEmployee('d-orlova', doctor())).rejects.toMatchObject(denied);
    await expect(api.updateUser('u-ivanova', { login: 'x.x', roles: ['manager'] })).rejects.toMatchObject(denied);
    await expect(api.resetPassword('u-gromova')).rejects.toMatchObject(denied);
  });

  it('справочник врачей для остальных ролей не содержит телефонов', async () => {
    as('admin');
    expect(JSON.stringify((await api.directory()).employees)).not.toContain('+7');
  });
});

describe('Сотрудники', () => {
  it('создаётся вместе со входом; пароль отдаётся один раз и нигде не хранится', async () => {
    const issued = await api.createEmployee(person(), { login: 'Schukina.Yu', roles: ['admin'] });
    expect(issued!.login).toBe('schukina.yu');
    expect(issued!.password).toMatch(/^[a-zA-Z2-9]{12}$/);
    expect(await userOf((await find('Щукина')).id)).toMatchObject({ mustChangePassword: true, blocked: false });
    expect(JSON.stringify(await api.staff())).not.toContain(issued!.password);
  });

  it('ошибка в доступе не оставляет сотрудника без входа', async () => {
    await expect(api.createEmployee(person(), { login: 'orlova.t', roles: ['admin'] })).rejects.toMatchObject({ code: 'LOGIN_TAKEN' });
    expect(await find('Щукина')).toBeUndefined();
  });

  it('повторный сотрудник и врач без специализации не проходят', async () => {
    await api.createEmployee(person());
    await expect(api.createEmployee(person())).rejects.toMatchObject({ code: 'DUPLICATE' });
    await expect(api.createEmployee(doctor({ specialty: undefined, lastName: 'Другая' }))).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('новый врач и новая фамилия сразу видны в справочнике', async () => {
    await api.createEmployee(doctor());
    const orlova = await find('Орлова');
    await api.updateEmployee('d-orlova', { ...orlova, lastName: 'Ветрова' });
    const names = (await api.directory()).employees.map((e) => e.shortName);
    expect(names).toEqual(expect.arrayContaining(['Щукина Ю.', 'Ветрова Т. А.']));
    expect((await api.staff()).events[0].text).toBe('изменено: фамилия');
  });

  it('врачу с приёмами нельзя сменить должность', async () => {
    await expect(api.updateEmployee('d-orlova', { ...(await find('Орлова')), position: 'admin' })).rejects.toMatchObject({ code: 'HAS_HISTORY' });
  });
});

describe('Увольнение', () => {
  it('врача с предстоящими визитами уволить нельзя, но вход закрыть можно', async () => {
    await expect(api.dismissEmployee('d-orlova', 'Уходит')).rejects.toMatchObject({ code: 'HAS_OPEN_WORK' });
    await api.setUserBlocked('u-orlova', true, 'Конфликт');
    expect(await userOf('d-orlova')).toMatchObject({ blocked: true, blockReason: 'Конфликт' });
  });

  it('после увольнения врача: вход закрыт, имя в истории есть, будущих смен нет, прошлые остались', async () => {
    const days = await api.range('2027-02-08', '2027-02-27');
    for (const d of days)
      for (const a of d.appointments.filter((x) => x.doctorId === 'd-novikov' && ['booked', 'confirmed', 'arrived'].includes(x.status))) await api.setStatus(a.id, 'cancelled', a.version, 'Другое');
    for (const w of (await api.waitlist()).filter((x) => x.doctorId === 'd-novikov')) await api.removeFromWaitlist(w.id, 'Передумал');
    await api.dismissEmployee('d-novikov', 'По собственному желанию');

    expect(await userOf('d-novikov')).toMatchObject({ blocked: true });
    expect((await api.directory()).employees.find((e) => e.id === 'd-novikov')).toMatchObject({ shortName: 'Новиков Д. Р.', dismissed: true });
    expect((await api.day('2027-02-09')).shifts.some((s) => s.doctorId === 'd-novikov')).toBe(false);
    expect((await api.day('2027-02-06')).shifts.some((s) => s.doctorId === 'd-novikov')).toBe(true);
    await expect(api.setUserBlocked('u-novikov', false)).rejects.toMatchObject({ code: 'DISMISSED' });
  });

  it('возвращённый в штат остаётся без входа, пока его не разблокируют', async () => {
    await api.rehireEmployee('e-rybakov');
    expect(await userOf('e-rybakov')).toMatchObject({ blocked: true });
    await api.setUserBlocked('u-rybakov', false);
    expect(await userOf('e-rybakov')).toMatchObject({ blocked: false });
  });
});

describe('Пользователи', () => {
  it('у сотрудника один вход, логин уволенного не выдаётся повторно', async () => {
    await expect(api.createUser('e-ivanova', { login: 'ivanova.b', roles: ['admin'] })).rejects.toMatchObject({ code: 'DUPLICATE' });
    await expect(api.createUser('e-sorokin', { login: 'RYBAKOV.O', roles: ['assistant'] })).rejects.toMatchObject({ code: 'LOGIN_TAKEN' });
  });

  it('роль врача только врачу, без ролей нельзя', async () => {
    await expect(api.updateUser('u-ivanova', { login: 'ivanova.a', roles: ['doctor'] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(api.updateUser('u-ivanova', { login: 'ivanova.a', roles: [] })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('управляющая не может закрыть доступ самой себе', async () => {
    const self = { code: 'SELF' };
    await expect(api.setUserBlocked('u-gromova', true, 'x')).rejects.toMatchObject(self);
    await expect(api.dismissEmployee('e-gromova', 'x')).rejects.toMatchObject(self);
    await expect(api.updateUser('u-gromova', { login: 'gromova.v', roles: ['admin'] })).rejects.toMatchObject(self);
  });

  it('смена ролей попадает в историю с прежними и новыми', async () => {
    await api.updateUser('u-ivanova', { login: 'ivanova.a', roles: ['admin', 'assistant'] });
    expect((await api.staff()).events[0]).toMatchObject({ who: 'manager', text: 'роли: Администратор → Администратор, Ассистент' });
  });

  it('логин предлагается по фамилии, занятый получает номер', () => {
    expect(suggestLogin('Щукина', 'Юлия', [])).toBe('schukina.yu');
    expect(suggestLogin('Орлова', 'Тамара', ['orlova.t'])).toBe('orlova.t2');
  });
});
