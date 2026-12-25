import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { createFirstManager, resetFromConsole } from '../../src/cli/manager';
import { describeApi, PASSWORD } from '../support/app';

describeApi('Вход и сессии (НФ-06)', (clinic) => {
  const idle = (userId: string, minutes: number) =>
    clinic.db.updateTable('user_session').set({ last_seen_at: sql<Date>`now() - make_interval(mins => ${minutes})` }).where('user_id', '=', userId).execute();

  it('без входа закрыто всё, кроме проверки здоровья', async () => {
    const c = clinic.anonymous();
    expect((await c.get('/health')).status).toBe(200);
    for (const path of ['/auth/me', '/employees', '/users', '/directories/doctors']) {
      expect(await c.get(path)).toMatchObject({ status: 401, body: { code: 'UNAUTHENTICATED' } });
    }
  });

  it('после входа /auth/me отдаёт права роли, cookie закрыта от скриптов', async () => {
    const p = await clinic.person('doctor', 'Орлова');
    const c = clinic.anonymous();
    const r = await c.post('/auth/login', { login: p.login.toUpperCase(), password: PASSWORD });
    expect(r.cookie).toMatch(/HttpOnly; SameSite=Strict; Secure/);
    const me = await c.get('/auth/me');
    expect(me.body).toMatchObject({ name: 'Орлова Т.', doctorId: p.employeeId, roles: ['doctor'], mustChangePassword: false });
    expect(me.body.permissions).toContain('encounter.edit');
    expect(me.body.permissions).not.toContain('staff.manage');
    // Токен в БД хранится только хэшем.
    const token = c.cookie!.split('=')[1]!;
    const s = await clinic.db.selectFrom('user_session').selectAll().where('user_id', '=', p.userId).executeTakeFirstOrThrow();
    expect(s.token_hash.toString('utf8')).not.toContain(token);
  });

  it('пять неверных паролей закрывают вход на 15 минут, потом он открывается', async () => {
    const p = await clinic.person('admin', 'Пауза');
    const c = clinic.anonymous();
    const attempt = (password: string) => c.post('/auth/login', { login: p.login, password });
    for (let i = 0; i < 5; i++) expect((await attempt('не тот')).body.code).toBe('LOGIN_FAILED');
    expect(await attempt(PASSWORD)).toMatchObject({ status: 429, body: { code: 'LOGIN_LOCKED' } });
    await clinic.db.updateTable('app_user').set({ locked_until: sql<Date>`now() - interval '1 second'` }).where('id', '=', p.userId).execute();
    expect((await attempt('не тот')).body.code).toBe('LOGIN_FAILED');
    expect((await attempt(PASSWORD)).status).toBe(204);
  });

  it('параллельный перебор не обходит счётчик', async () => {
    const p = await clinic.person('admin', 'Перебор');
    const codes = await Promise.all(Array.from({ length: 12 }, () => clinic.anonymous().post('/auth/login', { login: p.login, password: 'мимо' })));
    expect(codes.filter((r) => r.body.code === 'LOGIN_FAILED')).toHaveLength(5);
  });

  it('неизвестный логин отвечает так же, как неверный пароль', async () => {
    const p = await clinic.person('admin', 'Есть');
    const c = clinic.anonymous();
    expect(await c.post('/auth/login', { login: 'nobody', password: 'x' })).toEqual(await c.post('/auth/login', { login: p.login, password: 'x' }));
  });

  it('автовыход через 15 минут: фоновое обновление экрана сессию не продлевает, действия человека продлевают', async () => {
    const c = await clinic.as('admin');
    await idle(c.person.userId, 14);
    expect((await c.get('/auth/me')).status).toBe(200);
    const seen = () => clinic.db.selectFrom('user_session').select(sql<number>`extract(epoch from now() - last_seen_at)::int`.as('ago')).where('user_id', '=', c.person.userId).executeTakeFirstOrThrow();
    expect((await seen()).ago).toBeGreaterThan(800);
    expect((await c.get('/auth/me', { 'x-user-active': '1' })).status).toBe(200);
    expect((await seen()).ago).toBeLessThan(10);
    await idle(c.person.userId, 15);
    expect((await c.get('/auth/me', { 'x-user-active': '1' })).status).toBe(401);
  });

  it('с временным паролем доступна только его смена; после неё остальные сеансы закрыты', async () => {
    const p = await clinic.person('manager', 'Новая');
    const other = await clinic.login(p.login);
    const c = await clinic.login(p.login);
    await clinic.db.updateTable('app_user').set({ must_change_password: true }).where('id', '=', p.userId).execute();
    expect(await c.get('/employees')).toMatchObject({ status: 403, body: { code: 'PASSWORD_CHANGE_REQUIRED' } });
    expect((await c.get('/auth/me')).body.mustChangePassword).toBe(true);

    const change = (currentPassword: string, newPassword: string) => c.post('/auth/password', { currentPassword, newPassword });
    expect((await change('мимо', 'новый-пароль-1')).body.detail).toBe('Текущий пароль неверный.');
    expect((await change(PASSWORD, 'короткий')).body.code).toBe('VALIDATION');
    expect((await change(PASSWORD, PASSWORD)).body.code).toBe('VALIDATION');
    expect((await change(PASSWORD, `${p.login}-2027-год`)).body.detail).toBe('Пароль не должен содержать логин.');
    expect((await change(PASSWORD, 'новый-пароль-1')).status).toBe(204);
    expect((await c.get('/employees')).status).toBe(200);
    expect((await other.get('/auth/me')).status).toBe(401);
    await clinic.login(p.login, 'новый-пароль-1');
  });

  it('выход закрывает сессию на сервере, а не только в браузере', async () => {
    const c = await clinic.as('admin');
    const stolen = clinic.anonymous();
    stolen.cookie = c.cookie;
    expect((await c.post('/auth/logout')).status).toBe(204);
    expect((await stolen.get('/auth/me')).status).toBe(401);
  });

  it('вход, выход и ошибки входа попадают в журнал, пароль — нет, цепочка цела', async () => {
    const rows = await clinic.db.selectFrom('audit_log').selectAll().execute();
    expect(new Set(rows.map((r) => r.action))).toEqual(new Set(['login', 'login_failed', 'logout', 'password_change']));
    expect(JSON.stringify(rows)).not.toContain(PASSWORD);
    const { rows: check } = await sql<{ broken: number | null }>`SELECT audit_log_first_broken() AS broken`.execute(clinic.db);
    expect(check[0]!.broken).toBeNull();
  });
});

describeApi('Доступ управляющей с консоли сервера', (clinic) => {
  const args = ['Громова Вера Николаевна', 'Gromova.V', '8 900 000-55-01', 'Клиника', 'ООО Клиника', '7700000000', 'Москва'];

  it('создаёт первую управляющую один раз, пароль временный', async () => {
    const password = await createFirstManager(clinic.db, args);
    const c = await clinic.login('gromova.v', password);
    expect((await c.get('/auth/me')).body).toMatchObject({ roles: ['manager'], mustChangePassword: true });
    await expect(createFirstManager(clinic.db, args)).rejects.toThrow('Пользователи уже есть');
  });

  it('возвращает доступ, если пароль забыт', async () => {
    const password = await resetFromConsole(clinic.db, 'gromova.v');
    await clinic.login('gromova.v', password);
    await expect(resetFromConsole(clinic.db, 'nobody')).rejects.toThrow();
  });
});
