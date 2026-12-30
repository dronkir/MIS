import { sql } from 'kysely';
import { beforeAll, expect, it } from 'vitest';
import { HEALTH_QUESTIONS } from '../../src/modules/patients/health-questions';
import { PatientReader } from '../../src/modules/patients/patient-reader';
import { HealthService } from '../../src/modules/patients/health.service';
import { SubmissionsService } from '../../src/modules/patients/submissions.service';
import { type Client, describeApi, type TestPerson } from '../support/app';

type Staff = Client & { person: TestPerson };

/** Сценарии повторяют web/src/data/mock/{health-form,operator,screens-1208}.test.ts. Все пациенты вымышлены. */
describeApi('Пациенты (ПАЦ)', (clinic) => {
  let admin: Staff;
  let operator: Staff;
  let doctor: Staff;
  let assistant: Staff;
  let n = 0;
  beforeAll(async () => {
    admin = await clinic.as('admin', 'Иванова');
    operator = await clinic.as('operator', 'Мельникова');
    doctor = await clinic.as('doctor', 'Орлова');
    assistant = await clinic.as('assistant', 'Белкина');
  });

  const input = (p: object = {}) => ({ lastName: `Тестова${++n}`, firstName: 'Анна', middleName: 'Петровна', phone: `+7 911 000-${String(n).padStart(4, '0')}`, birthDate: '1990-05-05', ...p });
  const create = async (p: object = {}): Promise<string> => {
    const r = await admin.post('/patients', input(p));
    expect(r.status).toBe(201);
    return r.body.id;
  };
  const card = async (c: Client, id: string) => (await c.get(`/patients/${id}`)).body;
  const answers = (yes: Record<string, string | true> = {}) =>
    Object.fromEntries(HEALTH_QUESTIONS.map((q) => [q.id, q.id in yes ? { value: 'yes', ...(yes[q.id] !== true && { detail: yes[q.id] }) } : { value: 'no' }]));
  const online = (id: string, yes: Record<string, string | true> = {}) =>
    clinic.db.transaction().execute((trx) => clinic.app.get(HealthService).submitByPatient(trx, id, 'kiosk', answers(yes)));
  const submit = (id: string, data: object) => clinic.db.transaction().execute((trx) => clinic.app.get(SubmissionsService).submit(trx, id, 'kiosk', data));

  // ------------------------------------------------------------ создание и поиск

  it('новая карточка: номер карты, телефон в одном виде, согласия на напоминания нет', async () => {
    const r = await operator.post('/patients', input({ lastName: 'Новикова', phone: '8 (911) 777-00-01' }));
    expect(r.body).toMatchObject({ lastName: 'Новикова', phone: '+79117770001', birthDate: '1990-05-05', cardNo: expect.stringMatching(/^\d{6}$/), reminderChannel: null, sex: '' });
    expect((await card(admin, r.body.id)).markers).toEqual(['first']);
  });

  it.each([
    ['нет фамилии', { lastName: ' ' }, 'Укажите фамилию.'],
    ['чужой телефон', { phone: '123' }, 'Телефон: 10 цифр после +7, например +7 900 000-12-34'],
    ['несуществующая дата', { birthDate: '1990-02-30' }, 'Проверьте дату рождения.'],
    ['дата в будущем', { birthDate: '2999-01-01' }, 'Дата рождения не может быть в будущем.'],
    ['слишком старая дата', { birthDate: '1850-01-01' }, 'Проверьте год рождения.'],
  ])('карточка не создаётся: %s', async (_, patch, detail) => {
    expect(await admin.post('/patients', input(patch))).toMatchObject({ status: 422, body: { code: 'VALIDATION', detail } });
  });

  it('дубль по телефону и по ФИО с датой рождения; с force карточка создаётся', async () => {
    const first = input({ lastName: 'Ковалёва' });
    const { id } = (await admin.post('/patients', first)).body;
    const samePhone = { ...input(), phone: first.phone };
    expect(await operator.post('/patients', samePhone)).toMatchObject({ status: 409, body: { code: 'POSSIBLE_DUPLICATE', details: { patientId: id, name: 'Ковалёва А. П.', birthDate: '05.05.1990', reason: 'phone' } } });
    const samePerson = input({ lastName: 'КОВАЛЕВА' });
    expect((await operator.post('/patients', samePerson)).body).toMatchObject({ code: 'POSSIBLE_DUPLICATE', details: { patientId: id, reason: 'person' } });
    expect((await operator.post('/patients', { ...samePhone, force: true })).status).toBe(201);
  });

  it('двое одновременно заводят одного пациента: карточка одна', async () => {
    const p = input();
    const replies = await Promise.all([admin.post('/patients', p), operator.post('/patients', p)]);
    expect(replies.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('поиск: часть ФИО в любом порядке, е вместо ё, телефон с восьмёркой, спецсимволы не ломают', async () => {
    const id = await create({ lastName: 'Семёнов', firstName: 'Пётр', middleName: 'Ильич', phone: '+7 922 345-67-89' });
    const found = async (q: string) => (await operator.get(`/patients?q=${encodeURIComponent(q)}`)).body.map((p: { id: string }) => p.id);
    for (const q of ['семен', 'петр семенов', 'ильич', '8 922 345', '+7 (922) 345-67', '345-67', '6789']) expect(await found(q), q).toEqual([id]);
    for (const q of ['%', '_', '\\', 'нетакого', '8 922 999']) expect(await found(q), q).toEqual([]);
  });

  it('пациент другой клиники не виден и не меняется', async () => {
    const other = await clinic.db.insertInto('clinic').values({ name: 'Другая', legal_name: 'ООО', inn: '1', address: 'М' }).returning('id').executeTakeFirstOrThrow();
    const p = await clinic.db.insertInto('patient').values({ clinic_id: other.id, last_name: 'Чужой', first_name: 'П', birth_date: '1990-01-01', phone: '+79990000001' }).returning('id').executeTakeFirstOrThrow();
    expect((await admin.get('/patients?q=чужой')).body).toEqual([]);
    expect((await admin.get(`/patients/${p.id}`)).status).toBe(404);
    expect((await admin.patch(`/patients/${p.id}`, { email: 'a@b.test' })).status).toBe(404);
  });

  // -------------------------------------------------------------------- карточка

  it('правка меняет только переданные поля; номера паспорта и ИНН в журнал не попадают', async () => {
    const id = await create();
    const data = { passport: '45 00 123456', passportIssued: 'ОВД, 01.01.2010', address: 'Москва', email: 'a@example.test', inn: '123456789012', sex: 'Ж', representative: { fullName: 'Тестов П. П.', document: '45 00 654321' } };
    expect((await admin.patch(`/patients/${id}`, data)).status).toBe(204);
    expect((await admin.patch(`/patients/${id}`, { email: '' })).status).toBe(204);
    const { patient } = await card(admin, id);
    const { email: _, ...rest } = data;
    expect(patient).toMatchObject({ ...rest, middleName: 'Петровна' });
    expect(patient).not.toHaveProperty('email');
    const log = await clinic.db.selectFrom('audit_log').select(['summary', 'diff']).where('patient_id', '=', id).where('action', '=', 'update').orderBy('id').execute();
    expect(log.map((l) => l.summary)).toEqual(['изменено: пол, почта, адрес, паспорт, ИНН, законный представитель', 'изменено: почта']);
    expect(JSON.stringify(log)).not.toMatch(/123456|654321/);
    await admin.patch(`/patients/${id}`, { ...data, email: '' });
    expect((await clinic.db.selectFrom('audit_log').select('id').where('patient_id', '=', id).where('action', '=', 'update').execute()).length).toBe(2);
  });

  it.each([{ phone: null }, { lastName: null }, { lastName: '' }, { inn: '12' }, { email: 'нет' }, { sex: 'X' }, { birthDate: '2999-01-01' }])('правка не проходит: %j', async (patch) => {
    expect((await admin.patch(`/patients/${await create()}`, patch)).status).toBe(422);
  });

  it('открытие карточки пишется в журнал один раз за сеанс, а не при каждом обновлении экрана', async () => {
    const id = await create();
    await card(doctor, id);
    await card(doctor, id);
    await doctor.get(`/patients/${id}/timeline`);
    await card(operator, id);
    const views = await clinic.db.selectFrom('audit_log').select(['user_id', 'summary']).where('patient_id', '=', id).where('action', '=', 'view').orderBy('id').execute();
    expect(views).toEqual([
      { user_id: doctor.person.userId, summary: 'открыта карточка с медданными' },
      { user_id: operator.person.userId, summary: 'открыта карточка' },
    ]);
  });

  it('маркеры: ручные сохраняются, системные руками не ставятся', async () => {
    const id = await create({ birthDate: '2020-01-01' });
    expect((await admin.put(`/patients/${id}/markers`, { markers: ['debt'] })).body.detail).toBe('Системный маркер ставит только система.');
    expect((await admin.put(`/patients/${id}/markers`, { markers: ['anxious', 'vip'] })).status).toBe(204);
    expect(await card(operator, id)).toMatchObject({ debtKop: 0, markers: ['first', 'child', 'vip', 'anxious'], patient: { markers: ['vip', 'anxious'] } });
    expect((await admin.get('/directories/markers')).body).toHaveLength(10);
  });

  it('жалоба: оператор добавляет, администратор закрывает с причиной, текст не попадает в журнал', async () => {
    const id = await create();
    const c = (await operator.post(`/patients/${id}/complaints`, { text: 'Ноет зуб' })).body;
    expect(c).toMatchObject({ status: 'active', createdBy: 'Мельникова Т.' });
    const [first] = (await admin.get('/patients')).body;
    expect(first).toMatchObject({ id, activeComplaint: { text: 'Ноет зуб' }, markers: ['complaint', 'first'] });
    expect((await admin.post(`/patients/${id}/complaints/${c.id}/resolve`, { reason: ' ' })).body.detail).toBe('Укажите, почему жалоба закрыта.');
    expect((await admin.post(`/patients/${id}/complaints/${c.id}/resolve`, { reason: 'Прошло само' })).status).toBe(204);
    expect((await admin.post(`/patients/${id}/complaints/${c.id}/resolve`, { reason: 'Ещё раз' })).body.code).toBe('INVALID_STATUS');
    expect((await card(admin, id)).patient.complaints).toMatchObject([{ status: 'resolved', resolveReason: 'Прошло само' }]);
    expect((await card(operator, id)).patient.complaints).toEqual([]);
    const log = await clinic.db.selectFrom('audit_log').select(['summary', 'diff']).where('patient_id', '=', id).execute();
    expect(JSON.stringify(log)).not.toContain('Ноет');
  });

  // ------------------------------------------------------------------- документы

  it('документы: договор снимает «первичный», ИДС отмечает только врач, согласие включает SMS', async () => {
    const id = await create();
    const mark = (c: Client, kind: string, action = 'sign') => c.post(`/patients/${id}/documents`, { kind, action });
    expect((await mark(admin, 'contract', 'scan')).body.code).toBe('INVALID_STATUS');
    expect((await mark(admin, 'ids_therapy')).body.code).toBe('PERMISSION_DENIED');
    expect((await mark(operator, 'contract')).body.code).toBe('PERMISSION_DENIED');
    expect((await mark(assistant, 'ids_therapy')).body.code).toBe('PERMISSION_DENIED');
    expect((await mark(admin, 'health_form')).status).toBe(422);
    for (const [c, kind, action] of [[admin, 'contract'], [admin, 'contract'], [admin, 'contract', 'scan'], [assistant, 'pd_consent'], [admin, 'reminders_consent'], [doctor, 'ids_therapy']] as [Client, string, string?][]) {
      expect((await mark(c, kind, action)).status).toBe(204);
    }
    const s = await card(admin, id);
    expect(s.markers).toEqual([]);
    expect(s.patient.reminderChannel).toBe('sms');
    expect(s.patient.documents).toHaveLength(4);
    expect(s.patient.documents).toContainEqual({ kind: 'contract', signedAt: expect.any(String), signedBy: 'Иванова Т.', scanAttached: true });
    expect(s.patient.documents).toContainEqual({ kind: 'ids_therapy', signedAt: expect.any(String), signedBy: 'Орлова Т.', scanAttached: false });
    expect((await admin.get(`/patients/${id}/timeline`)).body.filter((e: { text: string }) => e.text.startsWith('Договор'))).toMatchObject([{ type: 'document', text: 'Договор на платные медицинские услуги · подписан, скан' }]);
    const brief = (await clinic.app.get(PatientReader).briefs({ clinicId: clinic.clinicId, permissions: [] } as never, [id])).get(id);
    expect(brief).toMatchObject({ adminDocsReady: true, signedIds: ['therapy'] });
  });

  // ------------------------------------------------------- анкета и предупреждения

  it('анкета не затирает предупреждение врача, а прежние версии сохраняются (ревью 21.12, п. 2.3)', async () => {
    const id = await create();
    const alert = (await doctor.post(`/patients/${id}/alerts`, { text: 'Обморок при анестезии' })).body;
    expect((await doctor.put(`/patients/${id}/health-form`, { answers: { asthma: { value: 'yes' } } })).body).toMatchObject({ code: 'VALIDATION', details: { diabetes: 'Нужен ответ.' } });
    expect((await doctor.put(`/patients/${id}/health-form`, { answers: answers({ allergy_drugs: 'пенициллин' }) })).status).toBe(204);
    expect((await doctor.put(`/patients/${id}/health-form`, { answers: answers({ asthma: true }) })).status).toBe(204);
    const s = await card(doctor, id);
    expect(s.patient).toMatchObject({ medicalAlerts: ['Бронхиальная астма', 'Обморок при анестезии'], doctorAlerts: [{ createdBy: 'Орлова Т.' }], healthForm: { version: 2, source: 'doctor', confirmedBy: 'Орлова Т.' } });
    expect(s.markers).toContain('medical');
    const versions = await clinic.db.selectFrom('health_form').select(['version', sql<string>`answers->'allergy_drugs'->>'detail'`.as('detail')]).where('patient_id', '=', id).orderBy('version').execute();
    expect(versions).toEqual([{ version: 1, detail: 'пенициллин' }, { version: 2, detail: null }]);
    await expect(clinic.db.updateTable('health_form').set({ answers: '{}' }).where('patient_id', '=', id).execute()).rejects.toThrow('immutable');

    expect((await doctor.post(`/patients/${id}/alerts/${alert.id}/remove`, {})).status).toBe(422);
    expect((await doctor.post(`/patients/${id}/alerts/${alert.id}/remove`, { reason: 'Ошибка' })).status).toBe(204);
    expect((await card(doctor, id)).patient.medicalAlerts).toEqual(['Бронхиальная астма']);
    expect((await doctor.post(`/patients/${id}/alerts/${alert.id}/remove`, { reason: 'Ошибка' })).status).toBe(404);
  });

  it('анкета из киоска не снимает подтверждённое, пока врач её не подтвердил; подтверждается только увиденная версия', async () => {
    const id = await create();
    expect((await doctor.post(`/patients/${id}/health-form/confirm`, { version: 1 })).status).toBe(404);
    await doctor.put(`/patients/${id}/health-form`, { answers: answers({ allergy_drugs: 'пенициллин' }) });
    await online(id, { asthma: true });
    expect((await card(doctor, id)).patient).toMatchObject({ medicalAlerts: ['Бронхиальная астма', 'Аллергия на лекарства: пенициллин'], healthForm: { version: 2, source: 'patient_online', filledBy: 'пациент' } });
    await online(id);
    expect((await doctor.post(`/patients/${id}/health-form/confirm`, { version: 2 })).body.code).toBe('VERSION_CONFLICT');
    expect((await card(admin, id)).hasMedicalAlert).toBe(true);
    expect((await doctor.post(`/patients/${id}/health-form/confirm`, { version: 3 })).status).toBe(204);
    const s = await card(doctor, id);
    expect(s).toMatchObject({ hasMedicalAlert: false, patient: { medicalAlerts: [], healthForm: { version: 3, confirmedBy: 'Орлова Т.' } } });
  });

  it('мужчине вопрос о беременности не задаётся и не сохраняется', async () => {
    const id = await create();
    await admin.patch(`/patients/${id}`, { sex: 'М' });
    await doctor.put(`/patients/${id}/health-form`, { answers: answers({ pregnancy: '5 месяцев' }) });
    expect((await card(doctor, id)).patient.healthForm.answers).not.toHaveProperty('pregnancy');
  });

  // ----------------------------------------------------- данные со слов пациента

  it('данные из киоска попадают в карточку только после проверки и только принятые поля (п. 9.3)', async () => {
    const id = await create();
    const before = (await card(admin, id)).patient.phone;
    await submit(id, { phone: '8 911 999-00-01', address: 'Тула', passport: '45 00 1' });
    await submit(id, { phone: '8 911 999-00-02', address: 'Тверь', lastName: 'Подмена' });
    const s = await card(admin, id);
    expect(s.patient.phone).toBe(before);
    expect(s.submission).toMatchObject({ channel: 'kiosk', data: { phone: '+79119990002', address: 'Тверь' } });
    expect(s.submission.data).not.toHaveProperty('lastName');
    expect(await card(assistant, id)).toHaveProperty('submission');
    expect(await card(operator, id)).not.toHaveProperty('submission');

    const url = `/patients/${id}/submissions/${s.submission.id}/review`;
    expect((await admin.post(url, { accept: ['inn'] })).status).toBe(422);
    expect((await admin.post(url, { accept: [] })).body.detail).toBe('Укажите, почему данные отклонены.');
    expect((await admin.post(url, { accept: ['address'] })).status).toBe(204);
    expect((await admin.post(url, { accept: ['phone'] })).body.code).toBe('INVALID_STATUS');
    const after = await card(admin, id);
    expect(after).not.toHaveProperty('submission');
    expect(after.patient).toMatchObject({ phone: before, address: 'Тверь' });
  });

  it('проверка устаревших данных не проходит: пациент уже отправил новые', async () => {
    const id = await create();
    await submit(id, { address: 'Тула' });
    const old = (await card(admin, id)).submission.id;
    await submit(id, { address: 'Тверь' });
    expect((await admin.post(`/patients/${id}/submissions/${old}/review`, { accept: ['address'] })).body.code).toBe('VERSION_CONFLICT');
  });

  // ----------------------------------------------------------------------- права

  it('оператор КЦ не видит медпредупреждений, документов и паспорта, администратор — ответов анкеты', async () => {
    const id = await create();
    await admin.patch(`/patients/${id}`, { passport: '45 00 123456', address: 'Москва', inn: '123456789012', email: 'a@example.test', representative: { fullName: 'Тестов П. П.', document: 'паспорт' } });
    await admin.post(`/patients/${id}/documents`, { kind: 'contract', action: 'sign' });
    await doctor.put(`/patients/${id}/health-form`, { answers: answers({ diabetes: '2 типа' }) });

    const o = await card(operator, id);
    expect(o).toMatchObject({ hasMedicalAlert: false, markers: [], patient: { documents: [], medicalAlerts: [], doctorAlerts: [], email: 'a@example.test', representative: { fullName: 'Тестов П. П.', document: '' } } });
    for (const key of ['passport', 'passportIssued', 'address', 'inn', 'healthForm']) expect(o.patient).not.toHaveProperty(key);
    const listed = (await operator.get(`/patients?q=${encodeURIComponent(o.patient.lastName)}`)).body;
    expect(listed[0].markers).not.toContain('medical');

    const a = await card(admin, id);
    expect(a).toMatchObject({ hasMedicalAlert: true, patient: { medicalAlerts: [], doctorAlerts: [] } });
    expect(a.patient).not.toHaveProperty('healthForm');
    expect(a.patient.documents.map((d: { kind: string }) => d.kind)).toContain('health_form');
    expect(JSON.stringify(a)).not.toContain('2 типа');
    expect((await card(assistant, id)).patient.medicalAlerts).toEqual(['Сахарный диабет: 2 типа']);
  });

  it('врач не видит телефон и почту и не узнаёт их поиском, проверкой данных и правкой (30.12)', async () => {
    const id = await create({ lastName: 'Скрытова', phone: '+7 933 111-22-33' });
    await admin.patch(`/patients/${id}`, { email: 'hidden@example.test' });
    await submit(id, { phone: '8 933 111-22-44', email: 'new@example.test', address: 'Тула' });

    const s = await card(doctor, id);
    expect(s.patient).toMatchObject({ lastName: 'Скрытова', phone: '', birthDate: '1990-05-05' });
    expect(s.patient).not.toHaveProperty('email');
    expect(s.submission.data).toEqual({ phone: '•••', email: '•••', address: 'Тула' });
    expect((await doctor.get('/patients?q=' + encodeURIComponent('Скрытова'))).body).toMatchObject([{ id, phone: '' }]);
    expect((await doctor.get('/patients?q=9331112233')).body).toEqual([]);
    for (const body of [{ phone: '+7 933 111-22-55' }, { email: 'x@example.test' }]) expect((await doctor.patch(`/patients/${id}`, body)).body.code).toBe('PERMISSION_DENIED');
    expect((await doctor.patch(`/patients/${id}`, { address: 'Тверь' })).status).toBe(204);

    expect((await assistant.get('/patients?q=9331112233')).body).toMatchObject([{ id, phone: '+79331112233' }]);
    expect(await card(assistant, id)).toMatchObject({ patient: { phone: '+79331112233', email: 'hidden@example.test' }, submission: { data: { phone: '+79331112244' } } });
  });

  it('каждая роль получает отказ там, где права нет', async () => {
    const id = await create();
    const x = '00000000-0000-0000-0000-000000000000';
    const calls: Record<string, (c: Client) => Promise<{ body: { code?: string } }>> = {
      create: (c) => c.post('/patients', input()),
      update: (c) => c.patch(`/patients/${id}`, { address: 'Тула' }),
      timeline: (c) => c.get(`/patients/${id}/timeline`),
      markers: (c) => c.put(`/patients/${id}/markers`, { markers: [] }),
      complaint: (c) => c.post(`/patients/${id}/complaints`, { text: 'Болит' }),
      resolve: (c) => c.post(`/patients/${id}/complaints/${x}/resolve`, { reason: 'x' }),
      contract: (c) => c.post(`/patients/${id}/documents`, { kind: 'contract', action: 'sign' }),
      ids: (c) => c.post(`/patients/${id}/documents`, { kind: 'ids_endo', action: 'sign' }),
      form: (c) => c.put(`/patients/${id}/health-form`, { answers: answers() }),
      confirm: (c) => c.post(`/patients/${id}/health-form/confirm`, { version: 1 }),
      alert: (c) => c.post(`/patients/${id}/alerts`, { text: 'x' }),
      unalert: (c) => c.post(`/patients/${id}/alerts/${x}/remove`, { reason: 'x' }),
      review: (c) => c.post(`/patients/${id}/submissions/${x}/review`, { accept: [] }),
    };
    const denied = async (c: Client) => {
      const out: string[] = [];
      for (const [name, call] of Object.entries(calls)) if ((await call(c)).body?.code === 'PERMISSION_DENIED') out.push(name);
      return out;
    };
    const medical = ['form', 'confirm', 'alert', 'unalert'];
    expect(await denied(admin)).toEqual(['ids', ...medical]);
    expect(await denied(await clinic.as('manager'))).toEqual(['ids', ...medical]);
    expect(await denied(operator)).toEqual(['update', 'timeline', 'markers', 'resolve', 'contract', 'ids', ...medical, 'review']);
    expect(await denied(doctor)).toEqual(['create', 'markers']);
    // Медицинские сведения ассистент только смотрит (22.12), а документы и данные для договора оформляет (29.12).
    expect(await denied(assistant)).toEqual(['create', 'markers', 'complaint', 'resolve', 'ids', ...medical]);
    expect((await clinic.anonymous().get('/patients')).status).toBe(401);
  });
});
