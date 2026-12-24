import { sql } from 'kysely';
import { beforeAll, expect, it } from 'vitest';
import { type Client, describeApi, type TestPerson } from '../support/app';

/** Сценарии повторяют web/src/data/mock/staff.test.ts: демо и сервер обязаны вести себя одинаково. */
describeApi('Сотрудники и пользователи (СОТ, АДМ-01)', (clinic) => {
  let manager: Client & { person: TestPerson };
  let n = 0;
  beforeAll(async () => {
    manager = await clinic.as('manager', 'Громова');
  });

  const person = (p: object = {}) => ({ lastName: `Щукина${++n}`, firstName: 'Юлия', middleName: '', position: 'admin', phone: '+7 900 000-66-01', ...p });
  const doctor = (p: object = {}) => person({ position: 'doctor', specialty: 'терапевт', ...p });
  const employee = async (id: string) => (await manager.get('/employees')).body.find((e: { id: string }) => e.id === id);
  const user = async (employeeId: string) => (await manager.get('/users')).body.find((u: { employeeId: string }) => u.employeeId === employeeId);
  const lastEvent = async () => (await manager.get('/employees/events')).body[0];
  const visit = async (doctorId: string, period: string, status = 'booked') => {
    const room = await clinic.db.insertInto('room').values({ clinic_id: clinic.clinicId, code: `r${++n}`, name: 'Кабинет' }).returning('id').executeTakeFirstOrThrow();
    const patient = await clinic.db
      .insertInto('patient')
      .values({ clinic_id: clinic.clinicId, last_name: 'Пациентов', first_name: 'Тест', birth_date: '1990-01-01', phone: '+79990000001' })
      .returning('id')
      .executeTakeFirstOrThrow();
    return clinic.db
      .insertInto('appointment')
      .values({ clinic_id: clinic.clinicId, patient_id: patient.id, doctor_id: doctorId, room_id: room.id, period: sql<string>`${sql.raw(period)}`, status: status as 'booked' })
      .returning(['id', 'room_id'])
      .executeTakeFirstOrThrow();
  };
  const FUTURE = `tstzrange(now() + interval '1 day', now() + interval '25 hours')`;
  const PAST = `tstzrange(now() - interval '25 hours', now() - interval '1 day')`;

  it.each(['admin', 'operator', 'doctor', 'assistant'] as const)('%s не видит и не меняет сотрудников и входы', async (role) => {
    const c = await clinic.as(role);
    const id = manager.person.employeeId;
    const u = manager.person.userId;
    const replies = await Promise.all([
      c.get('/employees'),
      c.get('/employees/events'),
      c.get('/users'),
      c.post('/employees', person()),
      c.patch(`/employees/${id}`, person()),
      c.post(`/employees/${id}/dismiss`, { reason: 'x' }),
      c.post(`/employees/${id}/rehire`),
      c.post('/users', { employeeId: id, login: 'xxx', roles: ['manager'] }),
      c.patch(`/users/${u}`, { login: 'xxx', roles: ['manager'] }),
      c.post(`/users/${u}/reset-password`),
      c.post(`/users/${u}/block`, { reason: 'x' }),
      c.post(`/users/${u}/unblock`),
    ]);
    expect(replies.map((r) => r.body.code)).toEqual(replies.map(() => 'PERMISSION_DENIED'));
  });

  it('справочник врачей доступен всем и не содержит телефонов и почты', async () => {
    await manager.post('/employees', doctor({ lastName: 'Справочная', email: 'doc@example.test' }));
    const r = await (await clinic.as('operator')).get('/directories/doctors');
    expect(r.body).toContainEqual(expect.objectContaining({ shortName: 'Справочная Ю.', specialty: 'терапевт', dismissed: false }));
    expect(JSON.stringify(r.body)).not.toMatch(/\+7|@/);
  });

  it('создаётся вместе со входом; пароль отдаётся один раз и подходит для первого входа', async () => {
    const r = await manager.post('/employees', person({ access: { login: 'Schukina.Yu', roles: ['admin'] } }));
    expect(r.status).toBe(201);
    expect(r.body.issued.login).toBe('schukina.yu');
    expect(r.body.issued.password).toMatch(/^[a-zA-Z2-9]{12}$/);
    expect(await user(r.body.id)).toMatchObject({ mustChangePassword: true, blocked: false, roles: ['admin'] });
    expect(await employee(r.body.id)).toMatchObject({ phone: '+79000006601' });
    const all = JSON.stringify([(await manager.get('/users')).body, (await manager.get('/employees/events')).body]);
    expect(all).not.toContain(r.body.issued.password);
    await clinic.login('schukina.yu', r.body.issued.password);
  });

  it('ошибка в доступе не оставляет сотрудника без входа', async () => {
    const input = person({ access: { login: manager.person.login, roles: ['admin'] } });
    expect((await manager.post('/employees', input)).body.code).toBe('LOGIN_TAKEN');
    expect((await manager.get('/employees')).body.some((e: { lastName: string }) => e.lastName === input.lastName)).toBe(false);
  });

  it.each([
    ['врач без специализации', { position: 'doctor' }, 'Выберите специализацию врача.'],
    ['другая должность без названия', { position: 'other' }, 'Напишите название должности.'],
    ['нет фамилии', { lastName: '  ' }, 'Укажите фамилию и имя.'],
    ['чужой телефон', { phone: '+1 212 555-01-01' }, 'Телефон: 10 цифр после +7, например +7 900 000-12-34'],
    ['роль врача не врачу', { access: { login: 'not.doctor', roles: ['doctor'] } }, 'Роль «Врач» можно дать только сотруднику с должностью «Врач».'],
    ['вход без ролей', { access: { login: 'no.roles', roles: [] } }, 'Выберите хотя бы одну роль.'],
  ])('не проходит: %s', async (_, patch, detail) => {
    expect(await manager.post('/employees', person(patch))).toMatchObject({ status: 422, body: { code: 'VALIDATION', detail } });
  });

  it('повторный сотрудник не проходит', async () => {
    const input = person();
    await manager.post('/employees', input);
    expect((await manager.post('/employees', { ...input, lastName: input.lastName.toUpperCase() })).body.code).toBe('DUPLICATE');
  });

  it('правка попадает в историю с автором, а «ничего не изменилось» — нет', async () => {
    const input = doctor();
    const { id } = (await manager.post('/employees', input)).body;
    expect((await manager.patch(`/employees/${id}`, { ...input, lastName: 'Ветрова' })).status).toBe(204);
    expect(await lastEvent()).toMatchObject({ employeeId: id, who: 'Громова Т.', text: 'изменено: фамилия' });
    const count = (await manager.get('/employees/events')).body.length;
    await manager.patch(`/employees/${id}`, { ...input, lastName: 'Ветрова' });
    expect((await manager.get('/employees/events')).body).toHaveLength(count);
  });

  it('врачу с приёмами нельзя сменить должность, без истории можно', async () => {
    const input = doctor();
    const { id } = (await manager.post('/employees', input)).body;
    await visit(id, PAST, 'completed');
    expect((await manager.patch(`/employees/${id}`, { ...input, position: 'admin' })).body.code).toBe('HAS_HISTORY');
    const fresh = doctor();
    const second = (await manager.post('/employees', fresh)).body.id;
    expect((await manager.patch(`/employees/${second}`, { ...fresh, position: 'admin' })).status).toBe(204);
    expect(await employee(second)).not.toHaveProperty('specialty');
  });

  it('врача с предстоящими визитами уволить нельзя, но вход закрыть можно, и открытый сеанс сразу обрывается', async () => {
    const d = await clinic.as('doctor');
    await visit(d.person.employeeId, FUTURE);
    expect(await manager.post(`/employees/${d.person.employeeId}/dismiss`, { reason: 'Уходит' })).toMatchObject({ status: 409, body: { code: 'HAS_OPEN_WORK', details: { visits: 1 } } });
    expect((await manager.post(`/users/${d.person.userId}/block`, { reason: 'Конфликт' })).status).toBe(204);
    expect(await user(d.person.employeeId)).toMatchObject({ blocked: true, blockReason: 'Конфликт' });
    expect((await d.get('/auth/me')).status).toBe(401);
    expect((await clinic.anonymous().post('/auth/login', { login: d.person.login, password: 'мимо' })).body.code).toBe('LOGIN_FAILED');
    await expect(clinic.login(d.person.login)).rejects.toThrow('LOGIN_BLOCKED');
  });

  it('увольнение снимает будущие смены, прошлые и имя остаются; возврат не открывает вход', async () => {
    const d = await clinic.as('doctor', 'Новиков');
    const id = d.person.employeeId;
    const { room_id } = await visit(id, PAST, 'completed');
    for (const period of [FUTURE, PAST]) {
      await clinic.db.insertInto('doctor_shift').values({ clinic_id: clinic.clinicId, employee_id: id, room_id, period: sql<string>`${sql.raw(period)}` }).execute();
    }
    expect((await manager.post(`/employees/${id}/dismiss`, { reason: 'По собственному желанию' })).status).toBe(204);
    const shifts = await clinic.db.selectFrom('doctor_shift').select(sql<boolean>`lower(period) > now()`.as('future')).where('employee_id', '=', id).where('deleted_at', 'is', null).execute();
    expect(shifts).toEqual([{ future: false }]);
    expect((await d.get('/auth/me')).status).toBe(401);
    expect(await employee(id)).toMatchObject({ dismissReason: 'По собственному желанию', dismissedAt: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) });
    expect((await manager.get('/directories/doctors')).body).toContainEqual(expect.objectContaining({ id, shortName: 'Новиков Т.', dismissed: true }));
    expect((await manager.post(`/users/${d.person.userId}/unblock`)).body.code).toBe('DISMISSED');

    expect((await manager.post(`/employees/${id}/rehire`)).status).toBe(204);
    expect(await user(id)).toMatchObject({ blocked: true, blockReason: 'Увольнение' });
    expect((await manager.post(`/users/${d.person.userId}/unblock`)).status).toBe(204);
    await clinic.login(d.person.login);
  });

  it('у сотрудника один вход, логин уволенного не выдаётся повторно', async () => {
    const gone = await clinic.person('admin', 'Рыбаков');
    await manager.post(`/employees/${gone.employeeId}/dismiss`, { reason: 'Ушёл' });
    const { id } = (await manager.post('/employees', person())).body;
    expect((await manager.post('/users', { employeeId: id, login: gone.login.toUpperCase(), roles: ['admin'] })).body.code).toBe('LOGIN_TAKEN');
    expect((await manager.post('/users', { employeeId: id, login: 'one.login', roles: ['admin'] })).status).toBe(201);
    expect((await manager.post('/users', { employeeId: id, login: 'two.login', roles: ['admin'] })).body.code).toBe('DUPLICATE');
  });

  it('смена ролей видна в истории, права складываются, старый сеанс закрыт', async () => {
    const a = await clinic.as('admin');
    expect((await manager.patch(`/users/${a.person.userId}`, { login: a.person.login, roles: ['admin', 'assistant'] })).status).toBe(204);
    expect((await lastEvent()).text).toBe('роли: Администратор → Администратор, Ассистент');
    expect((await a.get('/auth/me')).status).toBe(401);
    const me = await (await clinic.login(a.person.login)).get('/auth/me');
    expect(me.body.permissions).toEqual(expect.arrayContaining(['payment.create', 'materials.manage']));
  });

  it('сброс пароля закрывает сеанс, старый пароль не подходит', async () => {
    const a = await clinic.as('admin');
    const r = await manager.post(`/users/${a.person.userId}/reset-password`);
    expect((await a.get('/auth/me')).status).toBe(401);
    await expect(clinic.login(a.person.login)).rejects.toThrow('LOGIN_FAILED');
    await clinic.login(a.person.login, r.body.password);
  });

  it('управляющая не может закрыть доступ самой себе', async () => {
    const { employeeId, userId, login } = manager.person;
    const replies = [
      await manager.post(`/users/${userId}/block`, { reason: 'x' }),
      await manager.post(`/employees/${employeeId}/dismiss`, { reason: 'x' }),
      await manager.patch(`/users/${userId}`, { login, roles: ['admin'] }),
    ];
    expect(replies.map((r) => r.body.code)).toEqual(['SELF', 'SELF', 'SELF']);
  });

  it('две управляющие не могут одновременно закрыть вход друг другу', async () => {
    const second = await clinic.as('manager', 'Вторая');
    const replies = await Promise.all([
      manager.post(`/users/${second.person.userId}/block`, { reason: 'x' }),
      second.post(`/users/${manager.person.userId}/block`, { reason: 'x' }),
    ]);
    expect(replies.filter((r) => r.status === 204)).toHaveLength(1);
    const active = await clinic.db.selectFrom('app_user').select('id').where('id', 'in', [manager.person.userId, second.person.userId]).where('is_blocked', '=', false).execute();
    expect(active).toHaveLength(1);
  });

  it('чужая клиника не видна и не меняется', async () => {
    const other = await clinic.db.insertInto('clinic').values({ name: 'Другая', legal_name: 'ООО', inn: '1', address: 'x' }).returning('id').executeTakeFirstOrThrow();
    const foreign = await clinic.db.insertInto('employee').values({ clinic_id: other.id, last_name: 'Чужой', first_name: 'Т', position: 'admin', phone: '+79000009999' }).returning('id').executeTakeFirstOrThrow();
    const m = await clinic.as('manager', 'Третья');
    expect(JSON.stringify((await m.get('/employees')).body)).not.toContain('Чужой');
    expect((await m.post(`/employees/${foreign.id}/dismiss`, { reason: 'x' })).status).toBe(404);
  });
});
