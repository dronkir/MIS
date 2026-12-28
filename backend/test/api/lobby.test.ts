import { sql } from 'kysely';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RoleCode } from '../../src/modules/auth/permissions';
import { type Client, describeApi, type TestPerson } from '../support/app';

/** Сценарии повторяют web/src/data/mock/board.test.ts и devices.test.ts. */
describeApi('Табло и устройства в холле (ТБЛ)', (clinic) => {
  let admin: Client & { person: TestPerson };
  let doctor: Client & { person: TestPerson };
  let manager: Client & { person: TestPerson };
  let r1: string;
  let r2: string;
  let phone = 0;

  beforeAll(async () => {
    admin = await clinic.as('admin', 'Белова');
    doctor = await clinic.as('doctor', 'Орлова');
    manager = await clinic.as('manager', 'Громова');
    const rooms = await clinic.db
      .insertInto('room')
      .values([1, 2].map((n) => ({ clinic_id: clinic.clinicId, code: String(n), name: `Кабинет ${n}`, sort_order: n })))
      .returning('id')
      .execute();
    [r1, r2] = rooms.map((r) => r.id) as [string, string];
  });
  beforeEach(() => clinic.db.updateTable('appointment').set({ status: 'completed', called_at: null, called_seq: null }).where('status', 'in', ['arrived', 'in_chair', 'booked']).execute());

  /** Каждому визиту свой отрезок сегодняшнего дня: в БД визиты одного врача не пересекаются. */
  let slot = 0;
  const visit = async (p: { status?: 'booked' | 'arrived' | 'in_chair'; roomId?: string; docs?: boolean; dayShift?: number } = {}) => {
    const n = ++phone;
    const patient = await admin.post('/patients', { lastName: `Тайный${n}`, firstName: 'Пациент', phone: `+7 999 100-${String(n).padStart(4, '0')}`, birthDate: '1990-05-05', force: true });
    expect(patient.status, JSON.stringify(patient.body)).toBe(201);
    if (p.docs !== false) {
      for (const kind of ['contract', 'pd_consent']) expect((await admin.post(`/patients/${patient.body.id}/documents`, { kind, action: 'sign' })).status).toBeLessThan(300);
    }
    const start = sql<Date>`date_trunc('day', now() AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'Europe/Moscow' + make_interval(days => ${p.dayShift ?? 0}, mins => ${10 * slot++})`;
    const a = await clinic.db
      .insertInto('appointment')
      .values({
        clinic_id: clinic.clinicId,
        patient_id: patient.body.id,
        doctor_id: doctor.person.employeeId,
        room_id: p.roomId ?? r1,
        status: p.status ?? 'arrived',
        title: 'Лечение пульпита',
        period: sql<string>`tstzrange(${start}, ${start} + interval '10 minutes')`,
      })
      .returning(['id', 'version'])
      .executeTakeFirstOrThrow();
    return a;
  };
  const get = async (id: string) => (await admin.get(`/appointments/${id}`)).body;
  const room = async (id = r1, who: Client = admin) => (await who.get('/board')).body.rooms.find((r: { id: string }) => r.id === id);
  const invite = (a: { id: string; version: number }, who: Client = admin) => who.post(`/appointments/${a.id}/invite`, { version: a.version });

  describe('Приглашение', () => {
    it('появляется, повторяется с новым сигналом и снимается; сведений о пациентах в ответе нет', async () => {
      const a = await visit();
      expect((await invite(a)).status).toBe(204);
      const view = await get(a.id);
      const first = await room();
      expect(first.now).toEqual({ kind: 'invite', start: view.start, seq: view.called.seq });
      const answer = JSON.stringify((await admin.get('/board')).body);
      for (const secret of ['Тайный', view.patientPhone, view.patientId, view.id, view.title]) expect(answer).not.toContain(secret);

      expect((await invite(view)).status).toBe(204);
      expect((await room()).now.seq).toBeGreaterThan(first.now.seq);

      const again = await get(a.id);
      expect((await admin.send('DELETE', `/appointments/${a.id}/invite?version=${again.version}`)).status).toBe(204);
      expect((await room()).now.kind).not.toBe('invite');
      expect((await get(a.id)).called).toBeUndefined();
    });

    it('в кабинет приглашён один: новое приглашение снимает прежнее, даже если их отправили одновременно', async () => {
      const list = [await visit(), await visit(), await visit()];
      expect((await Promise.all(list.map((a) => invite(a)))).map((r) => r.status)).toEqual([204, 204, 204]);
      const called = await clinic.db.selectFrom('appointment').select('id').where('room_id', '=', r1).where('called_at', 'is not', null).execute();
      expect(called).toHaveLength(1);
    });

    it('исчезает, когда сняли отметку «Пришёл»', async () => {
      const a = await visit();
      await invite(a);
      const { version } = await get(a.id);
      expect((await admin.post(`/appointments/${a.id}/status`, { to: 'booked', version })).status).toBe(204);
      expect((await get(a.id)).called).toBeUndefined();
      expect((await room()).now.kind).not.toBe('invite');
    });

    it('отказывает, когда кабинет занят, нет документов, пациент не пришёл, не тот день или версия устарела', async () => {
      const code = async (a: { id: string; version: number }) => (await invite(a)).body?.code;
      expect(await code(await visit({ docs: false }))).toBe('DOCS_NOT_READY');
      expect(await code(await visit({ status: 'booked' }))).toBe('INVALID_STATUS');
      expect(await code(await visit({ dayShift: -2 }))).toBe('INVALID_STATUS');
      const a = await visit();
      expect(await code({ id: a.id, version: a.version + 1 })).toBe('VERSION_CONFLICT');
      await visit({ status: 'in_chair' });
      expect(await code(a)).toBe('ROOM_BUSY');
      expect(await code(await visit({ roomId: r2 }))).toBeUndefined();
    });

    it('приглашает администратор или лечащий врач, остальные нет', async () => {
      const a = await visit();
      const other = await clinic.as('doctor', 'Жукова');
      expect((await invite(a, other)).body.code).toBe('NOT_TREATING_DOCTOR');
      for (const role of ['operator', 'assistant'] as RoleCode[]) {
        const c = await clinic.as(role);
        expect((await invite(a, c)).body.code).toBe('PERMISSION_DENIED');
        expect((await c.get('/board')).status).toBe(403);
      }
      expect((await invite(a, doctor)).status).toBe(204);
    });
  });

  describe('Устройство', () => {
    const add = async (name = 'Телевизор') => (await manager.post('/devices', { kind: 'board', name })).body as { id: string; code: string };
    const listed = async (id: string) => (await manager.get('/devices')).body.find((d: { id: string }) => d.id === id);

    it('подключается кодом один раз и видит только табло', async () => {
      const { id, code } = await add();
      expect(await listed(id)).toMatchObject({ connected: false, online: false });
      const tv = clinic.anonymous();
      expect((await tv.get('/board')).status).toBe(401);
      const r = await tv.post('/device/connect', { code });
      expect(r.status).toBe(204);
      expect(r.cookie).toMatch(/^mm_device=.*HttpOnly; SameSite=Strict/);
      expect((await tv.get('/device')).body).toEqual({ kind: 'board', name: 'Телевизор' });
      expect((await tv.get('/board')).body.rooms).toHaveLength(2);
      expect(await listed(id)).toMatchObject({ connected: true, online: true });

      const a = await visit();
      const closed = await Promise.all([tv.get('/schedule/grid?from=2027-02-08&to=2027-02-08'), tv.get(`/appointments/${a.id}`), tv.get('/patients?q=Тайный'), tv.get('/devices'), tv.get('/auth/me'), invite(a, tv)]);
      expect(closed.map((x) => x.status)).toEqual(closed.map(() => 401));
      expect((await clinic.anonymous().post('/device/connect', { code })).body.code).toBe('WRONG_CODE');
    });

    it('отключается сразу, новый код отзывает прежнее подключение только после ввода', async () => {
      const { id, code } = await add();
      const old = clinic.anonymous();
      await old.post('/device/connect', { code });
      const fresh = await manager.post(`/devices/${id}/code`);
      expect((await old.get('/board')).status).toBe(200);
      const next = clinic.anonymous();
      expect((await next.post('/device/connect', { code: fresh.body.code })).status).toBe(204);
      expect((await old.get('/board')).status).toBe(401);
      expect((await next.get('/board')).status).toBe(200);

      expect((await manager.send('DELETE', `/devices/${id}`)).status).toBe(204);
      expect((await next.get('/board')).status).toBe(401);
      expect((await next.get('/device')).body.code).toBe('DEVICE_NOT_CONNECTED');
      expect(await listed(id)).toBeUndefined();
      expect((await manager.post(`/devices/${id}/code`)).status).toBe(404);
      const log = await clinic.db.selectFrom('audit_log').select(['action', 'session_id']).where('entity', '=', 'device').where('entity_id', '=', id).orderBy('id').execute();
      expect(log.map((x) => x.action)).toEqual(['create', 'login', 'update', 'login', 'delete']);
      expect(log[1]!.session_id).toBe(id);
    });

    it('перебор гасит код, просроченный код не действует', async () => {
      const { id, code } = await add();
      const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
      const tries = await Promise.all(Array.from({ length: 10 }, () => clinic.anonymous().post('/device/connect', { code: wrong })));
      expect(tries.every((r) => r.body.code === 'WRONG_CODE')).toBe(true);
      expect((await clinic.anonymous().post('/device/connect', { code })).body.code).toBe('WRONG_CODE');
      const next = (await manager.post(`/devices/${id}/code`)).body.code;
      await clinic.db.updateTable('device').set({ code_expires_at: sql<Date>`now() - interval '1 second'` }).where('id', '=', id).execute();
      expect((await clinic.anonymous().post('/device/connect', { code: next })).body.code).toBe('WRONG_CODE');
    });

    it('заводит и отключает только управляющая; киоск пока не подключается', async () => {
      const { id } = await add();
      for (const role of ['admin', 'operator', 'doctor', 'assistant'] as RoleCode[]) {
        const c = await clinic.as(role);
        const replies = await Promise.all([c.get('/devices'), c.post('/devices', { kind: 'board', name: 'x' }), c.post(`/devices/${id}/code`), c.send('DELETE', `/devices/${id}`)]);
        expect(replies.map((r) => r.status), role).toEqual([403, 403, 403, 403]);
      }
      expect((await manager.post('/devices', { kind: 'kiosk', name: 'Планшет' })).status).toBe(422);
      expect((await manager.post('/devices', { kind: 'board', name: '  ' })).status).toBe(422);
    });
  });
});
