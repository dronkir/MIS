import { sql } from 'kysely';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setOffer } from '../../src/cli/cabinet';
import { questionsFor } from '../../../web/src/domain/healthForm';
import { type Client, describeApi, type Reply, type TestPerson } from '../support/app';

/** Сценарии повторяют web/src/data/mock/cabinet.test.ts. Сервер живёт по настоящим часам, люди вымышлены. */
process.env.CABINET_TEST_CODES = '1';
process.env.CABINET_ORIGINS = 'https://site.example';
const HOUR = 3_600_000;
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' }).format(new Date());
const dayAt = (n: number) => new Date(Date.parse(TODAY) + n * 24 * HOUR).toISOString().slice(0, 10);
const at = (date: string, h: number) => new Date(`${date}T${String(h).padStart(2, '0')}:00:00+03:00`).toISOString();

describeApi('Кабинет пациента (ЛК)', (clinic) => {
  let admin: Client & { person: TestPerson };
  let doctor: TestPerson;
  let surgeon: TestPerson;
  let room: string;
  let n = 0;

  /** Браузер пациента: токен в заголовке, свой адрес. */
  class Visitor {
    token?: string;
    constructor(readonly ip = `10.0.${Math.floor(++n / 250)}.${n % 250}`) {}
    async send(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' | 'OPTIONS', path: string, body?: object, headers: Record<string, string> = {}): Promise<Reply & { headers: Record<string, unknown> }> {
      const r = await clinic.app.inject({
        method,
        url: `/api/public/v1${path}`,
        headers: { 'x-forwarded-for': this.ip, ...(this.token && { authorization: `Bearer ${this.token}` }), ...headers },
        ...(body && { payload: body }),
      });
      return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : undefined, headers: r.headers };
    }
    get = (p: string) => this.send('GET', p);
    post = (p: string, b: object = {}) => this.send('POST', p, b);
    async enter(phone: string, client?: 'site' | 'mobile') {
      const { demoCode } = (await this.post('/auth/otp', { phone, consent: true })).body;
      this.token = (await this.post('/auth/otp/verify', { phone, code: demoCode, client })).body.token;
      return this;
    }
    visits = async (person: string) => (await this.get(`/me/people/${person}/appointments`)).body;
    slots = async (q: Record<string, string>) => (await this.get(`/slots?${new URLSearchParams(q)}`)).body as { date: string; slots: { start: string; doctorId: string }[] }[];
    free = async (person: string, offerId: string) => (await this.slots({ personId: person, offerId })).flatMap((d) => d.slots);
    book = (person: string, offerId: string, slot: object, complaint?: string) => this.post(`/me/people/${person}/appointments`, { offerId, slot, complaint });
  }
  const phoneOf = () => `+7900555${String(++n).padStart(4, '0')}`;
  const newcomer = async (extra: object = {}, phone = phoneOf()) => {
    const v = await new Visitor().enter(phone);
    const r = await v.post('/me/people', { lastName: 'Новый', firstName: 'Иван', birthDate: '1990-01-01', reminders: true, ...extra });
    return { v, phone, reply: r, id: r.body.id as string };
  };
  const card = async (phone: string, birthDate = '1992-05-14') => (await admin.post('/patients', { lastName: 'Смирнова', firstName: 'Анна', phone, birthDate, force: true })).body.id as string;
  const dbVisit = async (patientId: string, start: Date, set: object = {}) =>
    (
      await clinic.db
        .insertInto('appointment')
        .values({ clinic_id: clinic.clinicId, patient_id: patientId, doctor_id: doctor.employeeId, room_id: room, title: 'Эндо 46', period: sql<string>`tstzrange(${start}, ${new Date(start.getTime() + HOUR / 2)})`, ...set })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;

  beforeAll(async () => {
    admin = await clinic.as('admin', 'Белова');
    doctor = await clinic.person('doctor', 'Орлова');
    surgeon = await clinic.person('doctor', 'Новиков');
    await clinic.db.updateTable('employee').set({ specialty_id: (eb) => eb.selectFrom('specialty').select('id').where('code', '=', 'surgeon') }).where('id', '=', surgeon.employeeId).execute();
    const category = await clinic.db.insertInto('service_category').values({ clinic_id: clinic.clinicId, name: 'Осмотры' }).returning('id').executeTakeFirstOrThrow();
    for (const code of ['К-1', 'К-2']) {
      const s = await clinic.db.insertInto('service').values({ clinic_id: clinic.clinicId, category_id: category.id, code, name: `Консультация ${code}`, default_minutes: 30, ids_kind: 'therapy', is_active: true }).returning('id').executeTakeFirstOrThrow();
      await clinic.db.insertInto('service_price').values({ service_id: s.id, price_kop: 150_000, valid_from: dayAt(-30) }).execute();
    }
    await setOffer(clinic.db, 'pain', 'К-1');
    await setOffer(clinic.db, 'therapist', 'К-1');
    await setOffer(clinic.db, 'surgeon', 'К-2');
    const rooms = await clinic.db.insertInto('room').values([1, 2].map((x) => ({ clinic_id: clinic.clinicId, code: String(x), name: `Кабинет ${x}` }))).returning('id').execute();
    room = rooms[0]!.id;
    await clinic.db
      .insertInto('doctor_shift')
      .values(
        [2, 3, 4, 5, 6, 35].flatMap((d) =>
          [doctor, surgeon].map((p, i) => ({ clinic_id: clinic.clinicId, employee_id: p.employeeId, room_id: rooms[i]!.id, period: sql<string>`tstzrange(${at(dayAt(d), 9)}, ${at(dayAt(d), 20)})` })),
        ),
      )
      .execute();
  });
  // Пределы SMS считаются на всю клинику: сценарии друг другу не мешают.
  beforeEach(() => clinic.db.updateTable('cabinet_code').set({ created_at: sql<Date>`created_at - interval '2 days'` }).execute());

  describe('Вход', () => {
    it('по номеру не узнать, лечится ли человек в клинике', async () => {
      const known = phoneOf();
      const id = await card(known);
      const strip = ({ status, body }: Reply) => ({ status, body: { ...body, demoCode: 'x' } });
      expect(strip(await new Visitor().post('/auth/otp', { phone: known, consent: true }))).toEqual(strip(await new Visitor().post('/auth/otp', { phone: phoneOf(), consent: true })));
      await clinic.db.updateTable('cabinet_code').set({ created_at: sql<Date>`now() - interval '1 day'` }).execute();
      const v = await new Visitor().enter(known);
      expect((await v.get('/me')).body).toEqual({ phone: known, people: [] });
      expect((await v.post('/me/identify', { birthDate: '1992-05-15' })).body).toEqual({ found: false });
      expect((await v.get(`/me/people/${id}/appointments`)).status).toBe(404);
      expect((await v.post('/me/identify', { birthDate: '1992-05-14' })).body).toEqual({ found: true });
      expect((await v.get('/me')).body.people).toEqual([{ id, name: 'Анна С.', child: false }]);
    });

    it('код нельзя подобрать, использовать дважды или после срока', async () => {
      const phone = phoneOf();
      const v = new Visitor();
      const { demoCode } = (await v.post('/auth/otp', { phone, consent: true })).body;
      const wrong = demoCode === '0000' ? '1111' : '0000';
      for (let i = 0; i < 4; i++) expect((await v.post('/auth/otp/verify', { phone, code: wrong })).body.code).toBe('WRONG_CODE');
      expect((await v.post('/auth/otp/verify', { phone, code: demoCode })).status).toBe(200);
      expect((await v.post('/auth/otp/verify', { phone, code: demoCode })).body.code).toBe('CODE_EXPIRED');

      const other = phoneOf();
      const code = (await v.post('/auth/otp', { phone: other, consent: true })).body.demoCode;
      const tries = await Promise.all(Array.from({ length: 12 }, () => v.post('/auth/otp/verify', { phone: other, code: code === '0000' ? '1111' : '0000' })));
      expect(tries.filter((r) => r.body.code === 'WRONG_CODE')).toHaveLength(5);
      expect((await v.post('/auth/otp/verify', { phone: other, code })).body.code).toBe('CODE_EXPIRED');

      const late = phoneOf();
      const old = (await v.post('/auth/otp', { phone: late, consent: true })).body.demoCode;
      await clinic.db.updateTable('cabinet_code').set({ created_at: sql<Date>`now() - interval '6 minutes'` }).where('phone', '=', late).execute();
      expect((await v.post('/auth/otp/verify', { phone: late, code: old })).body.code).toBe('CODE_EXPIRED');
    });

    it('SMS за счёт клиники не разослать: пределы на номер и на адрес, согласие обязательно', async () => {
      const phone = phoneOf();
      const v = new Visitor();
      expect((await v.post('/auth/otp', { phone, consent: false })).body.code).toBe('CONSENT_REQUIRED');
      expect((await v.post('/auth/otp', { phone: '+7 495 000-00-00', consent: true })).body.code).toBe('VALIDATION');
      const burst = await Promise.all(Array.from({ length: 6 }, () => v.post('/auth/otp', { phone, consent: true })));
      expect(burst.map((r) => r.status).sort()).toEqual([200, 429, 429, 429, 429, 429]);
      const one = new Visitor();
      const many = [];
      for (let i = 0; i < 21; i++) many.push((await one.post('/auth/otp', { phone: phoneOf(), consent: true })).status);
      expect(many.filter((s) => s === 200)).toHaveLength(20);
      expect(many.at(-1)).toBe(429);
    });

    it('дату рождения не подобрать', async () => {
      const phone = phoneOf();
      await card(phone);
      const v = await new Visitor().enter(phone);
      for (let i = 0; i < 5; i++) expect((await v.post('/me/identify', { birthDate: `195${i}-01-01` })).body).toEqual({ found: false });
      expect((await v.post('/me/identify', { birthDate: '1992-05-14' })).body.code).toBe('TOO_MANY');
    });

    it('без сеанса, после выхода и после простоя записи закрыты', async () => {
      expect((await new Visitor().get('/me')).body.code).toBe('SIGN_IN');
      const { v, id } = await newcomer();
      await v.post('/auth/logout');
      expect((await v.get(`/me/people/${id}/appointments`)).body.code).toBe('SIGN_IN');
      const idle = await newcomer();
      await clinic.db.updateTable('cabinet_session').set({ last_seen_at: sql<Date>`now() - interval '31 minutes'` }).where('phone', '=', idle.phone).execute();
      expect((await idle.v.get('/me')).status).toBe(401);
    });

    it('приложение не просит код после простоя, но и его сеанс не вечный', async () => {
      const phone = phoneOf();
      const app = await new Visitor().enter(phone, 'mobile');
      const age = (set: object) => clinic.db.updateTable('cabinet_session').set(set).where('phone', '=', phone).execute();
      await age({ last_seen_at: sql<Date>`now() - interval '89 days'`, created_at: sql<Date>`now() - interval '300 days'` });
      expect((await app.get('/me')).status).toBe(200);
      await age({ last_seen_at: sql<Date>`now() - interval '91 days'` });
      expect((await app.get('/me')).status).toBe(401);
      await age({ last_seen_at: sql<Date>`now()`, created_at: sql<Date>`now() - interval '366 days'` });
      expect((await app.get('/me')).status).toBe(401);
      expect((await new Visitor().post('/auth/otp/verify', { phone, code: '0000', client: 'staff' })).body.code).toBe('VALIDATION');
    });

    it('токен пациента не открывает API персонала, а чужой сайт не получает ответов', async () => {
      const { v } = await newcomer();
      const staff = await clinic.app.inject({ method: 'GET', url: '/api/v1/patients?q=a', headers: { authorization: `Bearer ${v.token}`, origin: 'https://site.example' } });
      expect(staff.statusCode).toBe(401);
      expect(staff.headers['access-control-allow-origin']).toBeUndefined();
      const ask = (origin: string) => v.send('OPTIONS', '/me', undefined, { origin, 'access-control-request-method': 'GET' });
      expect((await ask('https://site.example')).headers).toMatchObject({ 'access-control-allow-origin': 'https://site.example', 'access-control-allow-headers': 'authorization, content-type' });
      expect((await ask('https://evil.example')).headers['access-control-allow-origin']).toBeUndefined();
    });
  });

  describe('Карточка', () => {
    it('ребёнка записывают только с представителем, вторую карточку тому же человеку не заводят', async () => {
      const { v, reply } = await newcomer({ birthDate: `${Number(TODAY.slice(0, 4)) - 8}-01-01` });
      expect(reply.body.code).toBe('VALIDATION');
      const child = { lastName: 'Новый', firstName: 'Пётр', birthDate: `${Number(TODAY.slice(0, 4)) - 8}-01-01`, representative: 'Новая Анна', reminders: true };
      const a = (await v.post('/me/people', child)).body;
      expect(a).toMatchObject({ name: 'Пётр Н.', child: true });
      expect((await v.post('/me/people', { ...child, lastName: 'НОВЫЙ' })).body.id).toBe(a.id);
      const { patient } = (await admin.get(`/patients/${a.id}`)).body;
      expect(patient).toMatchObject({ source: 'Сайт', reminderChannel: 'sms', representative: { fullName: 'Новая Анна' }, documents: [{ kind: 'reminders_consent', signedBy: 'пациент через сайт' }] });
    });

    it('совпадение с карточкой на другом номере видит сотрудник, а не пациент', async () => {
      const old = await card(phoneOf());
      const { id, reply } = await newcomer({ lastName: 'Смирнова', firstName: 'Анна', birthDate: '1992-05-14' });
      expect(reply.status).toBe(201);
      expect(id).not.toBe(old);
      const log = await clinic.db.selectFrom('audit_log').select(['summary', 'user_id']).where('patient_id', '=', id).where('action', '=', 'create').executeTakeFirstOrThrow();
      expect(log).toEqual({ summary: 'карточка создана: пациент через сайт, возможный дубль', user_id: null });
    });
  });

  describe('Запись', () => {
    it('сразу видна персоналу и держит время', async () => {
      const { v, id } = await newcomer();
      const [slot] = await v.free(id, 'pain');
      expect((await v.book(id, 'pain', slot!)).body.code).toBe('VALIDATION');
      const r = await v.book(id, 'pain', slot!, 'Болит слева');
      expect(r.status).toBe(201);
      expect(JSON.stringify(r.body)).not.toMatch(/room|plan_?Id/i);
      const seen = (await admin.get(`/appointments/${r.body.id}`)).body;
      expect(seen).toMatchObject({ start: slot!.start, source: 'Сайт', firstVisit: true, createdBy: 'пациент через сайт', activeComplaint: { text: 'Болит слева' }, status: 'booked' });
      expect((await admin.get(`/patients/${id}`)).body.patient.complaints[0].createdBy).toBe('пациент через сайт');
      const other = await newcomer();
      expect((await other.v.book(other.id, 'pain', slot!, 'Болит')).body.code).toBe('APPOINTMENT_OVERLAP');
    });

    it('запись из приложения персонал отличает от записи с сайта', async () => {
      const v = await new Visitor().enter(phoneOf(), 'mobile');
      const { id } = (await v.post('/me/people', { lastName: 'Новый', firstName: 'Олег', birthDate: '1990-01-01', reminders: true })).body;
      const a = (await v.book(id, 'pain', (await v.free(id, 'pain'))[8]!, 'Болит справа')).body;
      const slot = (await v.slots({ visitId: a.id })).flatMap((d) => d.slots).at(-5)!;
      expect((await v.send('PATCH', `/me/appointments/${a.id}`, { slot, version: a.version })).status).toBe(204);
      const who = 'пациент через приложение';
      expect((await admin.get(`/appointments/${a.id}`)).body).toMatchObject({ source: 'Мобильное приложение', createdBy: who, reschedules: [{ who }] });
      const { patient } = (await admin.get(`/patients/${id}`)).body;
      expect(patient).toMatchObject({ source: 'Мобильное приложение', documents: [{ kind: 'reminders_consent', signedBy: who }], complaints: [{ createdBy: who }] });
    });

    it('одно время двоим не достаётся, предел записей не обойти двумя окнами', async () => {
      const people = await Promise.all(Array.from({ length: 4 }, () => newcomer()));
      const slot = (await people[0]!.v.free(people[0]!.id, 'therapist')).at(-1)!;
      const race = await Promise.all(people.map((p) => p.v.book(p.id, 'therapist', slot)));
      expect(race.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
      const { v, id } = await newcomer();
      const free = await v.free(id, 'surgeon');
      const greedy = await Promise.all([0, 2, 4, 6].map((i) => v.book(id, 'surgeon', free[i]!)));
      expect(greedy.filter((r) => r.status === 201)).toHaveLength(2);
      expect(greedy.find((r) => r.status !== 201)!.body.code).toBe('TOO_MANY_VISITS');
    });

    it('не дальше 30 дней, только предложенное время, без наложения на свои визиты', async () => {
      const { v, id } = await newcomer();
      const days = await v.slots({ personId: id, offerId: 'therapist' });
      expect(days.map((d) => d.date)).not.toContain(dayAt(35));
      expect(days.flatMap((d) => d.slots).every((x) => new Date(x.start).getUTCMinutes() % 30 === 0)).toBe(true);
      expect((await v.book(id, 'therapist', { start: at(dayAt(35), 10), doctorId: doctor.employeeId })).body.code).toBe('APPOINTMENT_OVERLAP');
      const surgeonAt = (await v.free(id, 'surgeon'))[20]!;
      await v.book(id, 'surgeon', surgeonAt);
      expect((await v.book(id, 'therapist', { start: surgeonAt.start, doctorId: doctor.employeeId })).body.code).toBe('SELF_OVERLAP');
      expect((await v.book(id, 'ortho', surgeonAt)).status).toBe(404);
    });
  });

  describe('Визит', () => {
    it('чужой визит не посмотреть, не перенести и не отменить', async () => {
      const mine = await newcomer();
      const { v } = await newcomer();
      const slot = (await mine.v.free(mine.id, 'therapist'))[0]!;
      const { id } = (await mine.v.book(mine.id, 'therapist', slot)).body;
      const replies = [await v.get(`/slots?visitId=${id}`), await v.send('PATCH', `/me/appointments/${id}`, { slot, version: 9 }), await v.post(`/me/appointments/${id}/confirm`, { version: 9 }), await v.post(`/me/appointments/${id}/cancel-request`, { version: 9 })];
      expect(replies.map((r) => r.body.code)).toEqual(replies.map(() => 'NOT_FOUND'));
    });

    it('перенос остаётся у того же врача и виден персоналу', async () => {
      const { v, id } = await newcomer();
      const a = (await v.book(id, 'therapist', (await v.free(id, 'therapist'))[3]!)).body;
      const slot = (await v.slots({ visitId: a.id })).flatMap((d) => d.slots).at(-3)!;
      expect(slot.doctorId).toBe(doctor.employeeId);
      expect((await v.send('PATCH', `/me/appointments/${a.id}`, { slot, version: 7 })).body.code).toBe('VERSION_CONFLICT');
      expect((await v.send('PATCH', `/me/appointments/${a.id}`, { slot, version: a.version })).status).toBe(204);
      const seen = (await admin.get(`/appointments/${a.id}`)).body;
      expect(seen).toMatchObject({ start: slot.start, status: 'booked', reschedules: [{ who: 'пациент через сайт' }] });
      expect((await admin.get(`/patients/${id}/timeline`)).body.find((e: { type: string }) => e.type === 'visit').who).toBe('пациент через сайт');
    });

    it('просьба об отмене держит время, её можно отозвать, решает администратор', async () => {
      const { v, id } = await newcomer();
      const a = (await v.book(id, 'therapist', (await v.free(id, 'therapist'))[5]!)).body;
      expect((await v.post(`/me/appointments/${a.id}/cancel-request`, { version: 1 })).status).toBe(204);
      expect((await v.visits(id))[0]).toMatchObject({ state: 'cancel_requested', canCancel: false, canConfirm: true });
      expect((await admin.get(`/appointments/${a.id}`)).body).toMatchObject({ status: 'booked', cancelRequestedAt: expect.any(String) });
      expect((await v.post(`/me/appointments/${a.id}/confirm`, { version: 2 })).status).toBe(204);
      expect((await v.visits(id))[0]).toMatchObject({ state: 'confirmed' });
      await v.post(`/me/appointments/${a.id}/cancel-request`, { version: 3 });
      expect((await admin.post(`/appointments/${a.id}/cancel-request`, { accept: true })).status).toBe(204);
      expect((await v.visits(id))[0]).toMatchObject({ state: 'cancelled', canMove: false });
    });

    it('меньше чем за 4 часа не перенести; прошедший приём без служебного названия', async () => {
      const { v, id } = await newcomer();
      const step = 5 * 60_000;
      const base = Math.ceil(Date.now() / step) * step;
      const near = await dbVisit(id, new Date(base + 3 * HOUR));
      await dbVisit(id, new Date(base - 48 * HOUR), { status: 'completed' });
      const list = await v.visits(id);
      expect(list.map((a: { title: string }) => a.title)).toEqual(['Приём', 'Эндо 46']);
      expect(list[1]).toMatchObject({ canMove: false, canCancel: true, canConfirm: true });
      expect((await v.send('PATCH', `/me/appointments/${near}`, { slot: { start: at(dayAt(4), 12), doctorId: doctor.employeeId }, version: 1 })).body.code).toBe('TOO_LATE');
    });

    it('визит по плану лечения раньше назначенного дня не перенести', async () => {
      const { v, id } = await newcomer();
      const plan = await clinic.db.insertInto('treatment_plan').values({ clinic_id: clinic.clinicId, patient_id: id, doctor_id: doctor.employeeId, title: 'Лечение 46' }).returning('id').executeTakeFirstOrThrow();
      const a = await dbVisit(id, new Date(Date.parse(at(dayAt(4), 19)) + HOUR / 2), { plan_id: plan.id });
      const days = await v.slots({ visitId: a });
      expect(days.map((d) => d.date)).toEqual([dayAt(4), dayAt(5), dayAt(6)]);
      expect((await v.visits(id))[0].byPlan).toBe(true);
    });
  });

  describe('Приложение: подготовка к визиту', () => {
    const DATA = { sex: 'Ж', passport: '45 00 000003', passportIssued: 'ГУВД Москвы', address: 'Москва' };
    const healthy = Object.fromEntries(questionsFor('Ж').map((q) => [q.id, { value: 'no' }]));
    const visitor = async () => {
      const phone = phoneOf();
      const v = await new Visitor().enter(phone, 'mobile');
      const { id } = (await v.post('/me/people', { lastName: 'Новая', firstName: 'Ольга', birthDate: '1990-01-01', reminders: true })).body;
      return { v, id: id as string, phone, prep: async () => (await v.get(`/me/people/${id}/prep`)).body.visit };
    };

    it('мои данные: правка с согласием и без визита, в карточку после сверки, номера закрыты', async () => {
      const { v, id, prep } = await visitor();
      expect(await prep()).toBeUndefined();
      const send = (data: object, consent = true) => v.post(`/me/people/${id}/profile-changes`, { data, consent });
      const profile = async () => (await v.get(`/me/people/${id}/profile`)).body;
      expect(await profile()).toMatchObject({ fullName: 'Новая Ольга', birthDate: '1990-01-01', minor: false, pending: [], consent: true, health: { status: 'missing' }, fields: { passport: '', sex: '' } });
      expect((await send(DATA, false)).body.code).toBe('CONSENT_REQUIRED');
      expect((await send({ ...DATA, email: 'a@b' })).body).toMatchObject({ code: 'VALIDATION', details: { email: expect.any(String) } });
      expect((await send(DATA)).status).toBe(204);
      expect(await profile()).toMatchObject({ fields: { passport: '45 •• ••••03', address: DATA.address }, pending: ['passport', 'passportIssued', 'address', 'sex'] });
      expect((await send({ passport: '46 00 000009' })).body).toMatchObject({ code: 'VALIDATION', details: { passportIssued: expect.any(String) } });
      // Прежние поля при дополнении не пропадают, уже указанный пол не меняется.
      expect((await send({ email: 'a@example.ru', sex: 'М' })).status).toBe(204);
      const { submission, patient } = (await admin.get(`/patients/${id}`)).body;
      expect(submission).toMatchObject({ channel: 'app', data: { ...DATA, email: 'a@example.ru' } });
      expect(patient.passport).toBeUndefined();
      await admin.post(`/patients/${id}/submissions/${submission.id}/review`, { accept: ['passport', 'passportIssued', 'address', 'sex', 'email'] });
      expect(await profile()).toMatchObject({ pending: [], fields: { address: DATA.address, email: 'a@example.ru' } });
      expect((await send({ address: 'Тверь' })).status).toBe(204);
      expect(await profile()).toMatchObject({ pending: ['address'], fields: { address: 'Тверь' } });
    });

    it('анкета только к визиту', async () => {
      const { v, id, prep } = await visitor();
      const send = (answers: object) => v.post(`/me/people/${id}/health-form`, { answers, consent: true });
      expect((await send(healthy)).body.code).toBe('INVALID_STATUS');
      const a = (await v.book(id, 'therapist', (await v.free(id, 'therapist')).at(-9)!)).body;
      expect(await prep()).toEqual({ visitId: a.id, start: a.start, data: ['passport', 'passportIssued', 'address', 'sex'], sent: false, signed: false, minor: false, sex: '', consent: true, health: true });
      expect((await v.post(`/me/people/${id}/profile-changes`, { data: DATA, consent: true })).status).toBe(204);
      expect(await prep()).toMatchObject({ data: [], sent: true, sex: 'Ж', health: true });
      expect((await send({})).body.code).toBe('VALIDATION');
      expect((await send(healthy)).status).toBe(204);
      expect(await prep()).toMatchObject({ health: false });
      expect((await v.get(`/me/people/${id}/profile`)).body.health).toEqual({ status: 'ok', filledAt: expect.any(String) });
    });

    it('отказ от напоминаний отзывает согласие, вернуть его можно там же', async () => {
      const { v, id } = await visitor();
      const set = (on: boolean) => v.send('PUT', `/me/people/${id}/reminders`, { on });
      const seen = async () => [(await v.get(`/me/people/${id}/reminders`)).body.on, (await admin.get(`/patients/${id}`)).body.patient.reminderChannel];
      expect(await seen()).toEqual([true, 'sms']);
      await set(false);
      expect(await seen()).toEqual([false, null]);
      await set(true);
      expect(await seen()).toEqual([true, 'sms']);
    });

    it('чужая карточка закрыта', async () => {
      const { id } = await visitor();
      const { v } = await visitor();
      const path = `/me/people/${id}`;
      const replies = [await v.get(`${path}/prep`), await v.get(`${path}/reminders`), await v.send('PUT', `${path}/reminders`, { on: false }), await v.get(`${path}/profile`), await v.post(`${path}/profile-changes`, { data: DATA, consent: true }), await v.post(`${path}/health-form`, { answers: healthy, consent: true })];
      expect(replies.map((r) => r.body.code)).toEqual(replies.map(() => 'NOT_FOUND'));
    });

    it('удаление доступа закрывает сеансы на всех устройствах, карточка остаётся', async () => {
      const { v, id, phone } = await visitor();
      await clinic.db.updateTable('cabinet_code').set({ created_at: sql<Date>`created_at - interval '2 days'` }).execute();
      const other = await new Visitor().enter(phone);
      expect((await v.send('DELETE', '/me')).status).toBe(204);
      expect([(await v.get('/me')).status, (await other.get('/me')).status]).toEqual([401, 401]);
      expect((await admin.get(`/patients/${id}`)).status).toBe(200);
    });
  });
});
