import { sql } from 'kysely';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppointmentsService } from '../../src/modules/schedule/appointments.service';
import type { Actor } from '../../src/modules/auth/actor';
import type { RoleCode } from '../../src/modules/auth/permissions';
import { type Client, describeApi, type TestPerson } from '../support/app';

/**
 * Сценарии повторяют web/src/data/mock: free-days, confirm, cancel-to-waitlist, operator.
 * Сервер живёт по настоящим часам, поэтому каждый сценарий берёт свой будущий день.
 */
const HOUR = 3_600_000;
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' }).format(new Date());
const dayAt = (step: number) => new Date(Date.parse(TODAY) + step * 24 * HOUR).toISOString().slice(0, 10);
const at = (date: string, h: number, m = 0) => new Date(`${date}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+03:00`).toISOString();

describeApi('Запись (РАС, КЦ)', (clinic) => {
  let admin: Client & { person: TestPerson };
  let operator: Client & { person: TestPerson };
  let doctor: Client & { person: TestPerson };
  let surgeon: TestPerson;
  let r1: string;
  let r2: string;
  let service: string;
  let archived: string;
  let day: string;
  let next = 1;
  let phone = 0;

  beforeAll(async () => {
    admin = await clinic.as('admin', 'Белова');
    operator = await clinic.as('operator', 'Мельникова');
    doctor = await clinic.as('doctor', 'Орлова');
    surgeon = await clinic.person('doctor', 'Новиков');
    await clinic.db.updateTable('employee').set({ specialty_id: (eb) => eb.selectFrom('specialty').select('id').where('code', '=', 'surgeon') }).where('id', '=', surgeon.employeeId).execute();
    const rooms = await clinic.db
      .insertInto('room')
      .values([1, 2].map((n) => ({ clinic_id: clinic.clinicId, code: String(n), name: `Кабинет ${n}`, sort_order: n })))
      .returning('id')
      .execute();
    [r1, r2] = rooms.map((r) => r.id) as [string, string];
    const category = await clinic.db.insertInto('service_category').values({ clinic_id: clinic.clinicId, name: 'Кариес' }).returning('id').executeTakeFirstOrThrow();
    const add = async (name: string, on: boolean) => {
      const s = await clinic.db
        .insertInto('service')
        .values({ clinic_id: clinic.clinicId, category_id: category.id, code: name, name, default_minutes: 60, ids_kind: 'endo', is_active: on, archived_at: on ? null : sql<Date>`now()` })
        .returning('id')
        .executeTakeFirstOrThrow();
      await clinic.db.insertInto('service_price').values({ service_id: s.id, price_kop: 550_000, valid_from: dayAt(-30) }).execute();
      return s.id;
    };
    service = await add('Лечение пульпита', true);
    archived = await add('Старая услуга', false);
  });

  const shift = (doctorId: string, date: string, from: number, to: number, roomId: string) =>
    clinic.db.insertInto('doctor_shift').values({ clinic_id: clinic.clinicId, employee_id: doctorId, room_id: roomId, period: sql<string>`tstzrange(${at(date, from)}, ${at(date, to)})` }).execute();
  /** Новый день: терапевт в первом кабинете 9–15, хирург во втором 9–18, сквозь перерыв. */
  beforeEach(async () => {
    day = dayAt(++next);
    await shift(doctor.person.employeeId, day, 9, 15, r1);
    await shift(surgeon.employeeId, day, 9, 18, r2);
  });

  const ok = async (r: Promise<{ status: number; body: unknown }>) => {
    const { status, body } = await r;
    expect(status, JSON.stringify(body)).toBeLessThan(300);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return body as any;
  };
  const patient = async (who: Client = operator) =>
    (await ok(who.post('/patients', { lastName: `Пациентов${++phone}`, firstName: 'Тест', phone: `+7 999 000-${String(phone).padStart(4, '0')}`, birthDate: '1990-05-05', force: true }))).id as string;
  const input = (patientId: string, h: number, p: object = {}) => ({ patientId, roomId: r1, start: at(day, h), durationMin: 60, serviceIds: [service], title: 'Лечение пульпита', source: 'Звонок', ...p });
  const book = async (h = 9, p: object = {}, who: Client = operator) => ok(who.post('/appointments', input(await patient(), h, p)));
  const get = async (id: string, who: Client = admin) => ok(who.get(`/appointments/${id}`));
  const status = (id: string, to: string, version: number, p: object = {}, who: Client = admin) => who.post(`/appointments/${id}/status`, { to, version, ...p });
  const move = (id: string, version: number, h: number, p: object = {}, who: Client = operator) =>
    who.patch(`/appointments/${id}`, { roomId: r1, start: at(day, h), durationMin: 60, version, reason: 'Просьба пациента', ...p });
  const free = async (p: object = {}, who: Client = operator) => (await ok(who.get(`/schedule/free?${new URLSearchParams({ from: day, to: day, durationMin: '60', ...p })}`)))[0];
  const waiting = async () => ok(operator.get('/waitlist'));
  /** Визит, который идёт прямо сейчас: смены для него не нужны. */
  const current = async (startedAgoMin: number, state = 'booked') => {
    const patientId = await patient();
    const extra = await clinic.db.insertInto('room').values({ clinic_id: clinic.clinicId, code: `x${++phone}`, name: 'Запасной', is_active: false }).returning('id').executeTakeFirstOrThrow();
    const d = await clinic.person('doctor', 'Сменный');
    const a = await clinic.db
      .insertInto('appointment')
      .values({ clinic_id: clinic.clinicId, patient_id: patientId, doctor_id: d.employeeId, room_id: extra.id, status: state as 'booked', title: 'Удаление зуба', period: sql<string>`tstzrange(now() - make_interval(mins => ${startedAgoMin}), now() + interval '1 hour')` })
      .returning('id')
      .executeTakeFirstOrThrow();
    await clinic.db.insertInto('appointment_service').values({ appointment_id: a.id, service_id: service, position: 0 }).execute();
    return { id: a.id, patientId, doctorId: d.employeeId };
  };
  const askCancel = (id: string) => clinic.db.updateTable('appointment').set({ cancel_requested_at: sql<Date>`now()` }).where('id', '=', id).execute();

  describe('Права', () => {
    it.each(['doctor'] as RoleCode[])('%s видит расписание и отмечает приход, но не записывает и не переносит', async (role) => {
      const c = await clinic.as(role);
      const a = await book();
      const w = await ok(operator.post('/waitlist', { patientId: a.patientId, taskType: 'Первичный приём', specialty: 'терапевт', date: day }));
      const replies = await Promise.all([
        c.post('/appointments', input(a.patientId, 12)),
        move(a.id, 1, 12, {}, c),
        ...['confirmed', 'booked', 'cancelled'].map((to) => status(a.id, to, 1, { reason: 'Другое' }, c)),
        c.post(`/appointments/${a.id}/cancel-request`, { accept: true }),
        c.post(`/appointments/${a.id}/script-ack`, { version: 1 }),
        c.get(`/schedule/free?from=${day}&to=${day}&durationMin=30`),
        c.get('/waitlist'),
        c.get('/waitlist?scope=closed'),
        c.post('/waitlist', { patientId: a.patientId, taskType: 'Первичный приём', specialty: 'терапевт', date: day }),
        c.post(`/waitlist/${w.id}/remove`, { reason: 'x' }),
      ]);
      expect(replies.map((r) => r.body.code)).toEqual(replies.map(() => 'PERMISSION_DENIED'));
      expect((await ok(c.get(`/schedule/grid?from=${day}&to=${day}`)))[0].appointments).toHaveLength(1);
    });

    it('ассистенту расписание закрыто (решение 30.12)', async () => {
      const c = await clinic.as('assistant');
      const a = await book();
      expect((await c.get(`/schedule/grid?from=${day}&to=${day}`)).status).toBe(403);
      expect((await status(a.id, 'arrived', 1, {}, c)).status).toBe(403);
    });

    it('оператор не отмечает приход и неявку и не видит «Мой день» врача', async () => {
      const a = await book();
      const replies = [await status(a.id, 'arrived', 1, {}, operator), await status(a.id, 'no_show', 1, {}, operator), await operator.get(`/schedule/doctors/${a.doctorId}?date=${day}`)];
      expect(replies.map((r) => r.body.code)).toEqual(replies.map(() => 'PERMISSION_DENIED'));
    });

    it('оператор видит услуги завершённого приёма, как управляющая', async () => {
      const { id, patientId } = await current(30, 'completed');
      const seen = await get(id, operator);
      expect(seen).toEqual(await get(id, await clinic.as('manager')));
      expect((await ok(operator.get(`/patients/${patientId}/appointments`)))[0]).toMatchObject({ title: 'Удаление зуба', serviceIds: [service] });
      expect(await get(id)).toMatchObject({ title: 'Удаление зуба', serviceIds: [service], missingIds: ['эндодонтия'] });
    });

    it('чужая клиника не видна', async () => {
      const other = await clinic.db.insertInto('clinic').values({ name: 'Другая', legal_name: 'ООО', inn: '1', address: 'x' }).returning('id').executeTakeFirstOrThrow();
      const a = await book();
      await clinic.db.updateTable('appointment').set({ clinic_id: other.id }).where('id', '=', a.id).execute();
      const replies = [await admin.get(`/appointments/${a.id}`), await move(a.id, 1, 12), await status(a.id, 'confirmed', 1), await admin.post(`/appointments/${a.id}/cancel-request`, { accept: true })];
      expect(replies.map((r) => r.status)).toEqual([404, 404, 404, 404]);
      expect((await ok(admin.get(`/schedule/grid?from=${day}&to=${day}`)))[0].appointments).toEqual([]);
    });
  });

  describe('Журнал записи', () => {
    it('день: визиты, смены и перерыв во всех кабинетах; в день без смен перерыва нет', async () => {
      const a = await book(10);
      const grid = await ok(admin.get(`/schedule/grid?from=${day}&to=${dayAt(next + 1)}`));
      expect(grid[0]).toMatchObject({ date: day, shifts: [{ roomId: r1, start: at(day, 9), end: at(day, 15) }, { roomId: r2 }] });
      expect(grid[0].appointments).toEqual([await get(a.id)]);
      expect(grid[0].blocks).toEqual([r1, r2].map((roomId) => ({ roomId, start: at(day, 15), end: at(day, 16), reason: 'Технический перерыв, запись закрыта' })));
      expect(grid[1]).toEqual({ date: dayAt(next + 1), appointments: [], shifts: [], blocks: [] });
    });

    it('загрузка считается по врачу, специализации и кабинету; отменённые не считаются', async () => {
      await book(9);
      const b = await book(11);
      await ok(status(b.id, 'cancelled', 1, { reason: 'Другое' }));
      const load = async (p: object) => (await ok(admin.get(`/schedule/load?${new URLSearchParams({ from: day, to: day, ...p })}`)))[0];
      expect(await load({})).toEqual({ date: day, shiftMin: 900, busyMin: 60, visits: 1 });
      expect(await load({ specialty: 'хирург' })).toMatchObject({ shiftMin: 540, busyMin: 0, visits: 0 });
      expect(await load({ doctorId: doctor.person.employeeId })).toMatchObject({ shiftMin: 360, visits: 1 });
      expect(await load({ roomId: r2 })).toMatchObject({ shiftMin: 540, visits: 0 });
    });

    it('день врача: только его визиты, по времени', async () => {
      const [b, a] = [await book(12), await book(9)];
      await book(10, { roomId: r2 });
      const list = await ok(doctor.get(`/schedule/doctors/${doctor.person.employeeId}?date=${day}`));
      expect(list.map((x: { id: string }) => x.id)).toEqual([a.id, b.id]);
    });

    it('период проверяется', async () => {
      for (const q of [`from=${day}&to=${dayAt(1)}`, `from=${day}&to=${dayAt(200)}`, 'from=2027-02-30&to=2027-03-01', 'from=x&to=y']) {
        expect((await admin.get(`/schedule/grid?${q}`)).body.code, q).toBe('VALIDATION');
      }
    });
  });

  describe('Свободное время', () => {
    it('любое предложенное время можно занять, перерыв не предлагается', async () => {
      const d = await free({ specialty: 'хирург' });
      expect(d.capacity).toBe(8); // 9–15 и 16–18
      const starts = d.slots.map((x: { start: string }) => x.start);
      expect(starts).toContain(at(day, 14));
      expect(starts).not.toContain(at(day, 14, 15));
      expect(starts).toContain(at(day, 16));
      const last = d.slots.at(-1);
      expect(await book(0, { roomId: last.roomId, start: last.start })).toMatchObject({ doctorId: surgeon.employeeId, start: at(day, 17) });
    });

    it('занятое время исчезает; когда мест нет, день закрыт', async () => {
      const q = { doctorId: doctor.person.employeeId };
      for (let left = 6; left > 0; left--) {
        const d = await free(q);
        expect(d.capacity).toBe(left);
        await book(0, { start: d.slots[0].start });
      }
      expect(await free(q)).toEqual({ date: day, working: true, slots: [], capacity: 0 });
    });

    it('при переносе визит не мешает сам себе, но прежнее время не предлагается', async () => {
      const a = await book(9);
      const starts = (await free({ doctorId: a.doctorId, movingId: a.id })).slots.map((x: { start: string }) => x.start);
      expect(starts).not.toContain(at(day, 9));
      expect(starts).toContain(at(day, 9, 15));
    });

    it('прошедший день и день без смен закрыты; к уволенному не записывают', async () => {
      expect(await free({ from: dayAt(-1), to: dayAt(-1) })).toMatchObject({ working: false, slots: [] });
      expect(await free({ from: dayAt(next + 1), to: dayAt(next + 1) })).toMatchObject({ working: false, slots: [] });
      const gone = await clinic.person('doctor', 'Уволенный');
      await clinic.db.updateTable('employee').set({ fired_at: TODAY, dismiss_reason: 'x' }).where('id', '=', gone.employeeId).execute();
      expect(await free({ doctorId: gone.employeeId })).toMatchObject({ working: false });
    });
  });

  describe('Создание визита', () => {
    it('врач берётся из смены; видно, кто записал; первый визит определяет сервер', async () => {
      const a = await book(9);
      expect(a).toMatchObject({ doctorId: doctor.person.employeeId, status: 'booked', version: 1, createdBy: 'Мельникова Т.', source: 'Звонок', serviceIds: [service], firstVisit: true, payment: 'none', dueKop: 0 });
      const { patientId } = await current(30, 'completed');
      expect(await ok(operator.post('/appointments', input(patientId, 11)))).toMatchObject({ firstVisit: false });
      const log = await clinic.db.selectFrom('audit_log').select(['action', 'patient_id', 'summary']).where('entity', '=', 'appointment').where('entity_id', '=', a.id).execute();
      expect(log).toEqual([{ action: 'create', patient_id: a.patientId, summary: expect.stringContaining('визит создан') }]);
    });

    it('отказы те же, что на экране записи', async () => {
      const id = await patient();
      await book(9);
      const attempt = async (p: object) => {
        const { body } = await operator.post('/appointments', { ...input(id, 10), ...p });
        return [body.code, body.detail];
      };
      expect(await attempt({ start: at(day, 8) })).toEqual(['NO_SHIFT', 'В это время в кабинете нет смены врача.']);
      expect(await attempt({ start: at(day, 14, 30) })).toEqual(['AFTER_SHIFT_END', 'Визит заканчивается в 15:30, а смена врача — в 15:00.']);
      expect(await attempt({ roomId: r2, start: at(day, 14, 30) })).toEqual(['ROOM_BLOCKED', 'Технический перерыв, запись закрыта: 15:00–16:00.']);
      expect(await attempt({ start: at(day, 9, 30) })).toEqual(['APPOINTMENT_OVERLAP', '60 минут не помещаются: в 09:00 в этом кабинете уже есть визит.']);
      expect(await attempt({ start: at(dayAt(-1), 10) })).toEqual(['PAST_DATE', 'Этот день уже прошёл. Выберите сегодняшний или будущий.']);
      expect(await attempt({ serviceIds: [archived] })).toEqual(['VALIDATION', 'Услуги нет в действующем прейскуранте. Выберите другую.']);
      expect(await attempt({ serviceIds: [] })).toEqual(['VALIDATION', 'Выберите услугу.']);
      expect(await attempt({ source: 'Мессенджер' })).toEqual(['VALIDATION', 'Выберите источник из списка.']);
      expect(await attempt({ start: `${day}T10:00:00` })).toEqual(['VALIDATION', 'Укажите дату и время визита.']);
      expect(await attempt({ start: at(day, 10, 3) })).toEqual(['VALIDATION', 'Время и длительность визита кратны 5 минутам.']);
      expect(await attempt({ durationMin: 0 })).toEqual(['VALIDATION', 'Длительность визита — от 5 минут до 8 часов.']);
      expect((await attempt({ patientId: service }))[0]).toBe('NOT_FOUND');
      expect(await ok(operator.get(`/patients/${id}/appointments`))).toEqual([]);
    });

    it('визит не длиннее услуги; при переносе уже назначенное время не урезается', async () => {
      const long = 'Не дольше 60 мин: больше услуга в прейскуранте не занимает.';
      expect((await operator.post('/appointments', input(await patient(), 9, { durationMin: 65 }))).body).toMatchObject({ code: 'VALIDATION', detail: long });
      const a = await book(9, { durationMin: 30 });
      expect((await move(a.id, 1, 10, { durationMin: 90 })).body).toMatchObject({ code: 'VALIDATION', detail: long });
      await ok(move(a.id, 1, 10));
      // Записан раньше, чем услугу сократили в прейскуранте.
      await sql`UPDATE service SET default_minutes = 45 WHERE id = ${service}`.execute(clinic.db);
      try {
        await ok(move(a.id, 2, 11));
        expect((await operator.post('/appointments', input(await patient(), 13))).body.code).toBe('VALIDATION');
      } finally {
        await sql`UPDATE service SET default_minutes = 60 WHERE id = ${service}`.execute(clinic.db);
      }
    });

    it('двое записывают на одно время одновременно: проходит один', async () => {
      const ids = await Promise.all([1, 2, 3, 4].map(() => patient()));
      const replies = await Promise.all(ids.map((id) => operator.post('/appointments', input(id, 9))));
      expect(replies.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
      expect(replies.filter((r) => r.status === 409).map((r) => r.body.code)).toEqual(Array(3).fill('APPOINTMENT_OVERLAP'));
    });

    it('жалоба привязывается к визиту, а после отмены переходит на следующий', async () => {
      const linked = async (patientId: string) => (await ok(admin.get(`/patients/${patientId}`))).patient.complaints.map((c: { appointmentId?: string }) => c.appointmentId);
      const a = await book(9, { complaint: { text: 'Болит зуб' } });
      expect(a.activeComplaint).toEqual({ text: 'Болит зуб' });
      expect(await linked(a.patientId)).toEqual([a.id]);
      await ok(status(a.id, 'cancelled', 1, { reason: 'Другое' }));
      expect(await linked(a.patientId)).toEqual([undefined]);
      const b = await ok(operator.post('/appointments', input(a.patientId, 11)));
      expect(await linked(a.patientId)).toEqual([b.id]);
      const summaries = await clinic.db.selectFrom('audit_log').select('summary').where('patient_id', '=', a.patientId).execute();
      expect(JSON.stringify(summaries)).not.toContain('Болит');
    });

    it('план лечения: только этого пациента, незакрытый', async () => {
      const patientId = await patient();
      const plan = async (owner: string, state: string) =>
        (await clinic.db.insertInto('treatment_plan').values({ clinic_id: clinic.clinicId, patient_id: owner, doctor_id: doctor.person.employeeId, title: 'Лечение 26', status: state }).returning('id').executeTakeFirstOrThrow()).id;
      const [mine, closed, foreign] = [await plan(patientId, 'agreed'), await plan(patientId, 'completed'), await plan(await patient(), 'agreed')];
      const attempt = async (planId: string, who: Client = admin) => (await who.post('/appointments', input(patientId, 9, { planId, serviceIds: [archived] }))).body;
      expect((await attempt(closed)).code).toBe('PLAN_CLOSED');
      expect((await attempt(foreign)).code).toBe('NOT_FOUND');
      const a = await attempt(mine);
      expect(a.planId).toBe(mine);
      expect((await get(a.id, operator)).planId).toBe(mine);
    });

    it('обязательный текст: подтверждение озвучивания попадает в журнал с номером редакции', async () => {
      const info = await ok(operator.get('/directories/booking'));
      expect(info).toMatchObject({ clinicAddress: 'Москва', bookingScript: { version: 1, text: expect.stringContaining('{doctor}') } });
      const a = await book(9);
      await ok(operator.post(`/appointments/${a.id}/script-ack`, { version: 1 }));
      expect((await operator.post(`/appointments/${a.id}/script-ack`, { version: 9 })).status).toBe(404);
      const log = await clinic.db.selectFrom('audit_log').select('summary').where('entity_id', '=', a.id).where('action', '=', 'script_ack').execute();
      expect(log).toEqual([{ summary: 'текст для пациента озвучен, редакция 1' }]);
    });
  });

  describe('Подтверждение', () => {
    it.each(['admin', 'operator', 'manager'] as RoleCode[])('%s подтверждает и снимает отметку; видно, кто и когда', async (role) => {
      const c = await clinic.as(role, 'Подтвердова');
      const a = await book();
      await ok(status(a.id, 'confirmed', 1, {}, c));
      expect(await get(a.id)).toMatchObject({ status: 'confirmed', confirmedBy: 'Подтвердова Т.', confirmedAt: expect.any(String), version: 2 });
      await ok(status(a.id, 'booked', 2, {}, c));
      const v = await get(a.id);
      expect(v.status).toBe('booked');
      expect(v).not.toHaveProperty('confirmedAt');
      expect(v).not.toHaveProperty('confirmedBy');
    });

    it('перенос на другое время сбрасывает подтверждение, смена длительности — нет', async () => {
      const a = await book(9);
      await ok(status(a.id, 'confirmed', 1));
      await ok(move(a.id, 2, 9, { durationMin: 30 }));
      expect(await get(a.id)).toMatchObject({ status: 'confirmed', end: at(day, 9, 30) });
      await ok(move(a.id, 3, 11));
      const v = await get(a.id);
      expect(v).toMatchObject({ status: 'booked', start: at(day, 11) });
      expect(v).not.toHaveProperty('confirmedAt');
    });

    it('после начала визита подтверждение не меняется, а до начала нельзя отметить неявку', async () => {
      const { id } = await current(5);
      expect((await status(id, 'confirmed', 1)).body.code).toBe('INVALID_STATUS');
      await ok(status(id, 'no_show', 1));
      const a = await book();
      expect((await status(a.id, 'no_show', 1)).body).toMatchObject({ code: 'INVALID_STATUS', detail: expect.stringContaining('ещё не наступило') });
    });

    it('ошибочную отметку «Пришёл» и «Не пришёл» администратор возвращает, подтверждение и жалоба остаются', async () => {
      const { id, patientId } = await current(5);
      await clinic.db.updateTable('appointment').set({ status: 'confirmed', confirmed_at: sql<Date>`now()` }).where('id', '=', id).execute();
      await clinic.db.insertInto('patient_complaint').values({ patient_id: patientId, appointment_id: id, text: 'Болит зуб', created_by: admin.person.userId }).execute();
      await ok(status(id, 'arrived', 1));
      expect((await status(id, 'booked', 2, {}, operator)).body.code).toBe('PERMISSION_DENIED');
      await ok(status(id, 'booked', 2));
      const v = await get(id);
      expect(v).toMatchObject({ status: 'confirmed', confirmedAt: expect.any(String) });
      expect(v).not.toHaveProperty('arrivedAt');
      await ok(status(id, 'no_show', 3));
      await ok(status(id, 'booked', 4));
      expect(await get(id)).toMatchObject({ status: 'confirmed', activeComplaint: { text: 'Болит зуб' } });
    });

    it('«Не пришёл» не вернуть, если время уже отдали, а вчерашнюю отметку не вернуть совсем', async () => {
      const a = await current(5);
      await ok(status(a.id, 'no_show', 1));
      const { room_id, doctor_id } = await clinic.db.selectFrom('appointment').select(['room_id', 'doctor_id']).where('id', '=', a.id).executeTakeFirstOrThrow();
      await clinic.db
        .insertInto('appointment')
        .values({ clinic_id: clinic.clinicId, patient_id: await patient(), doctor_id, room_id, status: 'booked', title: 'Осмотр', period: sql<string>`tstzrange(now(), now() + interval '30 minutes')` })
        .execute();
      expect((await status(a.id, 'booked', 2)).body).toMatchObject({ code: 'APPOINTMENT_OVERLAP', detail: expect.stringContaining('другому пациенту') });
      const old = await current(2 * 24 * 60, 'no_show');
      expect((await status(old.id, 'booked', 1)).body).toMatchObject({ code: 'INVALID_STATUS', detail: expect.stringContaining('в день визита') });
    });

    it('запрос пациента на отмену: «придёт» подтверждает, «отменить» освобождает время, второй раз не обработать', async () => {
      const [a, b] = [await book(9), await book(11)];
      await askCancel(a.id);
      await askCancel(b.id);
      const answer = (id: string, accept: boolean) => operator.post(`/appointments/${id}/cancel-request`, { accept });
      await ok(answer(a.id, false));
      const v = await get(a.id);
      expect(v).toMatchObject({ status: 'confirmed', confirmedBy: 'Мельникова Т.' });
      expect(v).not.toHaveProperty('cancelRequestedAt');
      await ok(answer(b.id, true));
      expect(await get(b.id)).toMatchObject({ status: 'cancelled', cancelReason: 'Просьба пациента' });
      expect((await answer(a.id, true)).body.code).toBe('INVALID_STATUS');
      expect((await answer(b.id, false)).body.code).toBe('INVALID_STATUS');
    });

    it('перенос закрывает запрос на отмену', async () => {
      const a = await book(9);
      await askCancel(a.id);
      await ok(move(a.id, 1, 11));
      expect(await get(a.id)).not.toHaveProperty('cancelRequestedAt');
    });
  });

  describe('Перенос и отмена', () => {
    it('в визите видно, кто и почему перенёс и отменил; отменённый второй раз не изменить', async () => {
      const a = await book(9);
      await ok(move(a.id, 1, 10, { roomId: r2 }));
      expect(await get(a.id)).toMatchObject({ doctorId: surgeon.employeeId, roomId: r2, reschedules: [{ who: 'Мельникова Т.', reason: 'Просьба пациента', fromStart: at(day, 9), toStart: at(day, 10) }] });
      expect((await ok(admin.get(`/patients/${a.patientId}/timeline`)))[0]).toMatchObject({ type: 'visit', who: 'Мельникова Т.', muted: true, text: expect.stringMatching(/^Перенесён с .* 09:00 на .* 10:00 · причина: просьба пациента$/) });
      for (const reason of [undefined, 'просто так', 'Изменение графика клиники']) {
        expect((await status(a.id, 'cancelled', 2, { reason }, operator)).body.code).toBe('VALIDATION');
      }
      await ok(status(a.id, 'cancelled', 2, { reason: 'Болезнь пациента' }, operator));
      expect(await get(a.id)).toMatchObject({ status: 'cancelled', cancelledBy: 'Мельникова Т.', cancelReason: 'Болезнь пациента', cancelledAt: expect.any(String) });
      expect((await status(a.id, 'cancelled', 3, { reason: 'Другое' })).body.code).toBe('INVALID_STATUS');
      expect((await move(a.id, 3, 11)).body.code).toBe('INVALID_STATUS');
      const log = await clinic.db.selectFrom('audit_log').select('summary').where('entity_id', '=', a.id).execute();
      expect(JSON.stringify(log)).not.toContain('Болезнь');
      await book(10, { roomId: r2 });
    });

    it('перенос проверяет время, причину и версию', async () => {
      const [a] = [await book(9), await book(11)];
      expect((await move(a.id, 1, 11)).body.code).toBe('APPOINTMENT_OVERLAP');
      expect((await move(a.id, 1, 12, { reason: 'Болезнь пациента' })).body.code).toBe('VALIDATION');
      expect((await move(a.id, 7, 12)).body.code).toBe('VERSION_CONFLICT');
      expect((await status(a.id, 'confirmed', 7)).body.code).toBe('VERSION_CONFLICT');
      expect(await get(a.id)).toMatchObject({ version: 1, start: at(day, 9) });
    });

    it('двое меняют один визит одновременно: проходит одно изменение', async () => {
      const a = await book(9);
      const replies = await Promise.all([move(a.id, 1, 11), status(a.id, 'cancelled', 1, { reason: 'Другое' })]);
      expect(replies.map((r) => r.status).sort()).toEqual([204, 409]);
    });
  });

  describe('Лист ожидания', () => {
    const wait = (p: object = {}) => ({ taskType: 'Продолжение лечения', specialty: 'терапевт', doctorId: doctor.person.employeeId, date: day, ...p });

    it('внести, увидеть и снять; второй раз снять нельзя', async () => {
      const patientId = await patient();
      const w = await ok(operator.post('/waitlist', { patientId, ...wait(), complaint: 'Выпала пломба', note: 'После 18:00' }));
      expect(w).toMatchObject({ ...wait(), status: 'waiting', doctorName: 'Орлова Т.', createdBy: 'Мельникова Т.', complaint: 'Выпала пломба', note: 'После 18:00' });
      expect(await waiting()).toContainEqual(w);
      expect((await operator.post(`/waitlist/${w.id}/remove`, { reason: ' ' })).body.code).toBe('VALIDATION');
      await ok(operator.post(`/waitlist/${w.id}/remove`, { reason: 'Передумал' }));
      expect((await operator.post(`/waitlist/${w.id}/remove`, { reason: 'Передумал' })).body.code).toBe('INVALID_STATUS');
      expect((await waiting()).some((x: { id: string }) => x.id === w.id)).toBe(false);
    });

    it('тип задачи и причина снятия — только действующие из справочника; «Другое» требует комментарий; итог виден в закрытых и у пациента', async () => {
      const patientId = await patient();
      const add = (p: object) => operator.post('/waitlist', { patientId, ...wait(p) });
      expect((await add({ taskType: undefined })).body.code).toBe('VALIDATION');
      expect((await add({ taskType: 'Без типа' })).body.detail).toBe('Выберите тип задачи из списка.');
      expect((await add({ note: 'я'.repeat(2001) })).body.code).toBe('VALIDATION');
      const w = await ok(add({ note: 'я'.repeat(2000) }));
      const still = await ok(add({}));
      const remove = (body: object) => operator.post(`/waitlist/${w.id}/remove`, body);
      expect((await remove({ reason: 'Просто так' })).body.detail).toBe('Выберите причину из списка.');
      expect((await remove({ reason: 'Другое', comment: ' ' })).body.code).toBe('VALIDATION');
      await ok(remove({ reason: 'Другое', comment: 'Уехал на полгода' }));

      const closed = await ok(operator.get('/waitlist?scope=closed'));
      expect(closed[0]).toMatchObject({ id: w.id, status: 'removed', taskType: 'Продолжение лечения', closed: { by: 'Мельникова Т.', reason: 'Другое', comment: 'Уехал на полгода' } });
      expect(closed.some((x: { status: string }) => x.status === 'waiting')).toBe(false);
      const own = await ok(operator.get(`/waitlist?scope=all&patientId=${patientId}`));
      expect(own.map((x: { id: string }) => x.id)).toEqual([still.id, w.id]);
      expect((await operator.get('/waitlist?scope=nope')).body.code).toBe('VALIDATION');
    });

    it('перенести дату: не в прошлое, не у снятого; в журнале прежняя и новая дата', async () => {
      const w = await ok(operator.post('/waitlist', { patientId: await patient(), ...wait() }));
      const to = dayAt(next + 7);
      const move = (date: string, c: Client = operator) => c.post(`/waitlist/${w.id}/date`, { date });
      await ok(move(to));
      expect((await waiting()).find((x: { id: string }) => x.id === w.id)).toEqual({ ...w, date: to });
      for (const bad of ['', '2027-02-30', dayAt(-1)]) expect((await move(bad)).body.code, bad).toBe('VALIDATION');
      expect((await move(to, doctor)).status).toBe(403);
      const log = await clinic.db.selectFrom('audit_log').select('summary').where('entity_id', '=', w.id).orderBy('id', 'desc').executeTakeFirstOrThrow();
      expect(log.summary).toBe(`дата в листе ожидания: ${[day, to].map((d) => d.split('-').reverse().join('.')).join(' → ')}`);
      await ok(operator.post(`/waitlist/${w.id}/remove`, { reason: 'Передумал' }));
      expect((await move(to)).body.code).toBe('INVALID_STATUS');
    });

    it('запись из листа закрывает строку; вторая запись по той же строке не проходит', async () => {
      const patientId = await patient();
      const w = await ok(operator.post('/waitlist', { patientId, ...wait() }));
      expect((await operator.post('/appointments', input(await patient(), 9, { waitlistId: w.id }))).body.code).toBe('VALIDATION');
      const replies = await Promise.all([9, 11].map((h) => operator.post('/appointments', input(patientId, h, { waitlistId: w.id }))));
      expect(replies.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(replies.find((r) => r.status === 409)!.body.code).toBe('WAITLIST_CLOSED');
      expect((await waiting()).some((x: { id: string }) => x.id === w.id)).toBe(false);
      const visit = replies.find((r) => r.status === 201)!.body;
      const [done] = await ok(operator.get(`/waitlist?scope=closed&patientId=${patientId}`));
      expect(done).toMatchObject({ id: w.id, status: 'booked', closed: { by: 'Мельникова Т.', visit: { appointmentId: visit.id, start: visit.start } } });
    });

    it.each(['admin', 'operator', 'manager'] as RoleCode[])('%s отменяет визит и сразу вносит в лист; видно, какой визит отменён', async (role) => {
      const c = await clinic.as(role, 'Отменова');
      const a = await book(9);
      await ok(status(a.id, 'cancelled', 1, { reason: 'Просьба пациента', waitlist: wait({ note: 'После 18:00' }) }, c));
      expect((await get(a.id)).status).toBe('cancelled');
      expect((await waiting()).find((x: { patientId: string }) => x.patientId === a.patientId)).toMatchObject({
        ...wait(),
        note: 'После 18:00',
        createdBy: 'Отменова Т.',
        cancelledVisit: { appointmentId: a.id, title: a.title, start: a.start },
      });
    });

    it('если в лист внести нельзя, визит остаётся в силе', async () => {
      const a = await book(9);
      const attempt = async (p: object) => (await status(a.id, 'cancelled', 1, { reason: 'Другое', waitlist: wait(p) })).body.code;
      expect(await attempt({ date: dayAt(-1) })).toBe('VALIDATION');
      expect(await attempt({ specialty: 'хирург' })).toBe('VALIDATION');
      expect(await attempt({ specialty: 'волшебник', doctorId: undefined })).toBe('VALIDATION');
      await ok(operator.post('/waitlist', { patientId: a.patientId, ...wait() }));
      expect(await attempt({})).toBe('ALREADY_WAITING');
      expect(await get(a.id)).toMatchObject({ status: 'booked', version: 1 });
      expect((await waiting()).filter((x: { patientId: string }) => x.patientId === a.patientId)).toHaveLength(1);
    });

    it('врача, которого ждут, уволить нельзя; к уволенному в лист не вносят', async () => {
      const manager = await clinic.as('manager', 'Громова');
      const d = await clinic.person('doctor', 'Ушедший');
      const patientId = await patient();
      const w = await ok(operator.post('/waitlist', { patientId, ...wait({ doctorId: d.employeeId }) }));
      const dismiss = () => manager.post(`/employees/${d.employeeId}/dismiss`, { reason: 'Ушёл' });
      expect((await dismiss()).body).toMatchObject({ code: 'HAS_OPEN_WORK', detail: expect.stringContaining('(в листе ожидания: 1)'), details: { visits: 0, waiting: 1 } });
      await ok(operator.post(`/waitlist/${w.id}/remove`, { reason: 'Передумал' }));
      await ok(dismiss());
      expect((await operator.post('/waitlist', { patientId, ...wait({ doctorId: d.employeeId }) })).body.detail).toBe('Этот врач больше не работает. Выберите другого.');
    });
  });

  describe('Стык с приёмом', () => {
    it('«В кресле» и «Завершён» ставит только приём', async () => {
      const { id, patientId, doctorId } = await current(5);
      expect((await status(id, 'in_chair', 1)).body.code).toBe('USE_START_VISIT');
      expect((await status(id, 'completed', 1)).body.code).toBe('USE_CLOSE_ENCOUNTER');
      const service = clinic.app.get(AppointmentsService, { strict: false });
      const actor = { clinicId: clinic.clinicId, userId: doctor.person.userId, employeeId: doctorId, permissions: ['patient.card.view'] } as unknown as Actor;
      const inTrx = <T>(fn: (trx: Parameters<AppointmentsService['start']>[0]) => Promise<T>) => clinic.db.transaction().execute(fn);
      const plan = await clinic.db.insertInto('treatment_plan').values({ clinic_id: clinic.clinicId, patient_id: patientId, doctor_id: doctorId, title: 'Лечение' }).returning('id').executeTakeFirstOrThrow();

      await expect(inTrx((trx) => service.start(trx, actor, id, plan.id))).rejects.toMatchObject({ code: 'INVALID_STATUS' });
      await ok(status(id, 'arrived', 1));
      await expect(inTrx((trx) => service.complete(trx, actor, id))).rejects.toMatchObject({ code: 'INVALID_STATUS' });
      await inTrx((trx) => service.start(trx, actor, id, plan.id));
      await inTrx((trx) => service.complete(trx, actor, id));
      const [v] = await service.views(actor, [id]);
      expect(v).toMatchObject({ status: 'completed', planId: plan.id, version: 4, arrivedAt: expect.any(String), startedAt: expect.any(String), closedAt: expect.any(String) });
      const history = await clinic.db.selectFrom('appointment_history').select('new_status').where('appointment_id', '=', id).orderBy('id').execute();
      expect(history.map((h) => h.new_status)).toEqual(['arrived', 'in_chair', 'completed']);
    });
  });
});
