import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';
import { clinicToday } from '../../src/common/text';
import { TOOTH_STATUS, TOOTH_STATUS_ORDER } from '../../../web/src/domain/dental';
import { type Client, describeApi, type Reply, type TestPerson } from '../support/app';

type Staff = Client & { person: TestPerson };
type Item = { id: string; serviceId: string; name: string; stage: string; pendingSince?: string; state: string };

/** Сценарии повторяют web/src/data/mock/{plan-first,composite-services,flow}.test.ts. Все пациенты и цены вымышлены. */
describeApi('План лечения и приём (ПЛН, ЗФ, ДНВ)', (clinic) => {
  let admin: Staff;
  let manager: Staff;
  let doctor: Staff;
  let other: Staff;
  let consult: string;
  let caries: string;
  let crown: string; // другой вид вмешательства: нужен свой ИДС
  let roomId: string;
  let n = 0;

  beforeAll(async () => {
    admin = await clinic.as('admin', 'Иванова');
    manager = await clinic.as('manager', 'Громова');
    doctor = await clinic.as('doctor', 'Орлова');
    other = await clinic.as('doctor', 'Жукова');
    const today = await clinic.db.transaction().execute((trx) => clinicToday(trx, clinic.clinicId));
    const categoryId = (await manager.post('/service-categories', { name: 'Тестовый раздел', direction: 'therapy' })).body.id;
    const service = async (code: string, name: string, priceKop: number, p: object = {}) => {
      const { id } = (await manager.post('/services', { code, name, categoryId, durationMin: 60, idsKind: 'therapy', consultation: false, includes: [], ...p })).body;
      await manager.post(`/services/${id}/prices`, { priceKop, from: today });
      expect((await manager.post('/services/activate', { ids: [id] })).status).toBe(204);
      return id as string;
    };
    consult = await service('Т-1', 'Консультация', 150_000, { consultation: true });
    caries = await service('Т-2', 'Лечение кариеса', 550_000, { includes: ['Анестезия', 'Пломба'] });
    crown = await service('Т-3', 'Коронка', 2_000_000, { idsKind: 'ortho' });
    await clinic.db.insertInto('icd10').values([{ code: 'K04.0', title: 'Пульпит' }, { code: 'Z01.2', title: 'Обследование' }]).execute();
    roomId = (await clinic.db.insertInto('room').values({ clinic_id: clinic.clinicId, code: 'T', name: 'Кабинет Т' }).returning('id').executeTakeFirstOrThrow()).id;
  });

  // ------------------------------------------------------------- подготовка

  const newPatient = async (docs = ['contract', 'pd_consent', 'ids_therapy']): Promise<string> => {
    const { id } = (await admin.post('/patients', { lastName: `Тестов${++n}`, firstName: 'Олег', phone: `+7 911 100-${String(n).padStart(4, '0')}`, birthDate: '1990-05-05' })).body;
    for (const kind of docs) expect((await (kind.startsWith('ids_') ? doctor : admin).post(`/patients/${id}/documents`, { kind, action: 'sign' })).status).toBeLessThan(300);
    return id;
  };
  /** Пациент уже пришёл. Запись и приход проверяет блок «Запись», здесь строка ставится сразу. */
  const visit = async (patientId: string, serviceIds = [consult], p: { status?: 'arrived' | 'confirmed' | 'completed'; doctor?: Staff } = {}): Promise<string> => {
    const start = new Date(Date.UTC(2027, 0, 1) + ++n * 3_600_000);
    const { id } = await clinic.db
      .insertInto('appointment')
      .values({
        clinic_id: clinic.clinicId,
        patient_id: patientId,
        doctor_id: (p.doctor ?? doctor).person.employeeId,
        room_id: roomId,
        period: sql<string>`tstzrange(${start}, ${new Date(start.getTime() + 1_800_000)})`,
        status: p.status ?? 'arrived',
        ...(p.status === 'confirmed' && { confirmed_at: sql<Date>`now()` }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (serviceIds.length > 0) await clinic.db.insertInto('appointment_service').values(serviceIds.map((service_id, position) => ({ appointment_id: id, service_id, position }))).execute();
    return id;
  };
  const start = (id: string, body: object, c: Client = doctor) => c.post(`/appointments/${id}/start`, body);
  const begin = async (id: string, body: object = { newPlan: { title: 'Лечение 36' } }): Promise<string> => {
    const r = await start(id, body);
    expect(r).toMatchObject({ status: 201 });
    return r.body.planId;
  };
  const plan = async (id: string) => (await doctor.get(`/plans/${id}`)).body;
  const agree = async (id: string): Promise<Reply> => doctor.post(`/plans/${id}/agree`, { version: (await plan(id)).version });
  const add = (planId: string, serviceId: string, p: object = {}) => doctor.post(`/plans/${planId}/items`, { serviceId, ...p });
  const diary = (p: object = {}) => ({ complaints: '', anamnesis: '', objective: '', treatment: 'Осмотр', recommendations: '', diagnoses: [{ code: 'K04.0', tooth: '36' }], recallWeeks: null, ...p });
  const close = (id: string, services: object[], p: object = {}, c: Client = doctor) => c.post(`/encounters/${id}/close`, { ...diary(p), services });
  const of = (i: Item) => ({ serviceId: i.serviceId, planItemId: i.id });
  const encounter = async (id: string, c: Client = doctor) => (await c.get(`/encounters/${id}`)).body;
  const logs = (entityId: string) => clinic.db.selectFrom('audit_log').selectAll().where('entity_id', '=', entityId).orderBy('id').execute();

  /** Идущий приём с подписанным планом из одной консультации. */
  const running = async () => {
    const patientId = await newPatient();
    const id = await visit(patientId);
    const planId = await begin(id);
    expect((await agree(planId)).status).toBe(204);
    return { patientId, id, planId, item: (await plan(planId)).items[0] as Item };
  };

  // ------------------------------------------------------------------ права

  it.each(['admin', 'operator', 'assistant', 'manager'] as const)('%s не начинает приём, не меняет план, формулу и дневник', async (role) => {
    const c = await clinic.as(role);
    const { id, planId, patientId, item } = await running();
    const replies = await Promise.all([
      start(id, { planId }, c),
      c.post(`/plans/${planId}/items`, { serviceId: caries }),
      c.post(`/plans/${planId}/stages`, { title: 'Этап' }),
      c.post(`/plans/${planId}/agree`, { version: 1 }),
      ...(role === 'manager' ? [] : [c.post(`/plans/${planId}/transfer`, { doctorId: other.person.employeeId, reason: 'Врач заболел' })]),
      c.post('/dental-charts', { patientId, planId, teeth: {} }),
      c.put(`/encounters/${id}`, diary()),
      close(id, [of(item)], {}, c),
      c.post(`/encounters/${id}/decline-treatment`),
    ]);
    expect(replies.map((r) => [r.status, r.body.code])).toEqual(replies.map(() => [403, 'PERMISSION_DENIED']));
  });

  it('приём и формулу видит врач; оператор КЦ и администратор — только план; ассистент ничего', async () => {
    const { id, planId, patientId } = await running();
    const codes = async (c: Client) => (await Promise.all([`/encounters/${id}`, `/patients/${patientId}/dental-charts`, `/plans/${planId}`, `/plans/${planId}/signed/1`, `/plans?patientId=${patientId}`].map((p) => c.get(p)))).map((r) => r.status);
    expect(await codes(await clinic.as('doctor', 'Другой'))).toEqual([200, 200, 200, 200, 200]);
    expect(await codes(await clinic.as('assistant'))).toEqual([403, 403, 403, 403, 403]);
    expect(await codes(admin)).toEqual([403, 403, 200, 200, 200]);
    const operator = await clinic.as('operator');
    expect(await codes(operator)).toEqual([403, 403, 200, 200, 200]);
    for (const c of [operator, admin]) expect((await c.get(`/patients/${patientId}/active-plans`)).body).toMatchObject([{ id: planId, status: 'agreed', itemCount: 1, doneCount: 0, totalKop: 150_000, paidKop: 0 }]);
  });

  it('другая клиника не видит план, приём и подписанную смету', async () => {
    const { id, planId, patientId } = await running();
    const c2 = await clinic.db.insertInto('clinic').values({ name: 'Другая', legal_name: 'ООО', inn: '1', address: 'М' }).returning('id').executeTakeFirstOrThrow();
    const stranger = await clinic.as('doctor', 'Чужая');
    await clinic.db.updateTable('employee').set({ clinic_id: c2.id }).where('id', '=', stranger.person.employeeId).execute();
    const s = await clinic.login(stranger.person.login);
    for (const p of [`/plans/${planId}`, `/plans/${planId}/signed/1`, `/plans?patientId=${patientId}`, `/encounters/${id}`, `/patients/${patientId}/active-plans`]) expect((await s.get(p)).status, p).toBe(404);
    for (const r of [await s.post(`/plans/${planId}/stages`, { title: 'x' }), await start(id, { planId }, s), await s.post('/dental-charts', { patientId, planId, teeth: {} })]) expect(r.status).toBe(404);
  });

  it('приём другого врача: ни начать, ни писать, ни закрыть', async () => {
    const { id, planId, item } = await running();
    const fresh = await visit(await newPatient());
    for (const r of [await start(fresh, { newPlan: { title: 'Чужой' } }, other), await other.put(`/encounters/${id}`, diary()), await close(id, [of(item)], {}, other), await other.post(`/encounters/${id}/decline-treatment`)])
      expect(r).toMatchObject({ status: 403, body: { code: 'NOT_TREATING_DOCTOR' } });
    expect(await other.post(`/plans/${planId}/items`, { serviceId: caries, appointmentId: id })).toMatchObject({ body: { code: 'NOT_TREATING_DOCTOR' } });
  });

  // ----------------------------------------------------- ПЛН-05: выбор лечения

  describe('ПЛН-05: приём начинается с выбора лечения', () => {
    it('нужен ровно один выбор и название', async () => {
      const id = await visit(await newPatient());
      for (const body of [{}, { newPlan: { title: ' ' } }, { planId: caries, newPlan: { title: 'Лечение' } }]) expect(await start(id, body)).toMatchObject({ status: 422, body: { code: 'VALIDATION' } });
    });

    it('план другого пациента не выбрать', async () => {
      const { planId } = await running();
      expect(await start(await visit(await newPatient()), { planId })).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });
    });

    it('без договора, согласия на ПДн и ИДС по услуге записи приём не начинается', async () => {
      const id = await visit(await newPatient(['contract']), [consult, crown]);
      const r = await start(id, { newPlan: { title: 'Лечение' } });
      expect(r).toMatchObject({ body: { code: 'CONSENTS_MISSING' } });
      for (const doc of ['терап', 'ортопед']) expect(r.body.detail.toLowerCase()).toContain(doc);
    });

    it('пациент не отмечен пришедшим — приём не начинается', async () => {
      const id = await visit(await newPatient(), [consult], { status: 'confirmed' });
      expect(await start(id, { newPlan: { title: 'Лечение' } })).toMatchObject({ body: { code: 'INVALID_STATUS' } });
    });

    it('новое лечение: первый шаг — план из услуг записи, затем подпись', async () => {
      const id = await visit(await newPatient(), [consult, caries]);
      const r = await start(id, { newPlan: { title: 'Обследование' } });
      expect(r.body).toMatchObject({ next: 'plan' });
      const p = await plan(r.body.planId);
      expect(p).toMatchObject({ title: 'Обследование', status: 'draft', doctorId: doctor.person.employeeId, stages: ['Этап 1'], signed: [], number: expect.any(Number) });
      expect(p.items.map((i: Item) => i.serviceId)).toEqual([consult, caries]);
      expect((await encounter(id)).appointment).toMatchObject({ status: 'in_chair', planId: p.id });
    });

    it('в рамках лечения: врач сразу в приёме, план не меняется', async () => {
      const { patientId, planId } = await running();
      const second = await visit(patientId);
      expect((await start(second, { planId })).body).toEqual({ planId, next: 'visit' });
      expect((await plan(planId)).items).toHaveLength(1);
    });

    it('острая боль: пустой план, услуга — через изменение плана и подпись', async () => {
      const id = await visit(await newPatient());
      const r = await start(id, { newPlan: { title: 'Острая боль 11', urgent: true } });
      expect(r.body.next).toBe('visit');
      expect((await plan(r.body.planId)).items).toEqual([]);
      await add(r.body.planId, caries, { tooth: '11', appointmentId: id });
      const [item] = (await plan(r.body.planId)).items;
      expect(item).toMatchObject({ stage: 'Неотложная помощь', tooth: '11' });
      expect(await close(id, [of(item)])).toMatchObject({ body: { code: 'PLAN_NOT_AGREED' } });
      await agree(r.body.planId);
      expect((await close(id, [of(item)])).status).toBe(204);
    });

    it('двойное нажатие «Начать приём»: один приём и один план', async () => {
      const patientId = await newPatient();
      const id = await visit(patientId);
      const replies = await Promise.all([1, 2].map(() => start(id, { newPlan: { title: 'Лечение' } })));
      expect(replies.map((r) => r.status).sort()).toEqual([201, 409]);
      expect((await doctor.get(`/plans?patientId=${patientId}`)).body).toHaveLength(1);
    });

    it('архивная услуга из записи в новый план не попадает', async () => {
      const { id: categoryId } = await clinic.db.selectFrom('service_category').select('id').limit(1).executeTakeFirstOrThrow();
      const svc = await clinic.db.insertInto('service').values({ clinic_id: clinic.clinicId, category_id: categoryId, name: 'Старая услуга', ids_kind: 'therapy' }).returning('id').executeTakeFirstOrThrow();
      const planId = await begin(await visit(await newPatient(), [svc.id, consult]));
      expect((await plan(planId)).items.map((i: Item) => i.serviceId)).toEqual([consult]);
    });
  });

  // ------------------------------------------------------------- план и подпись

  describe('ПЛН-03: план и подписанная смета', () => {
    it('позиция — снимок: правка прейскуранта её не меняет; цену и состав берёт сервер', async () => {
      const { planId } = await running();
      await add(planId, caries, { stage: 'Этап 2', tooth: '14–16', priceKop: 1 });
      await clinic.db.updateTable('service_component').set({ name: 'Изменено' }).where('service_id', '=', caries).where('position', '=', 1).execute();
      const item = (await plan(planId)).items.at(-1);
      await clinic.db.updateTable('service_component').set({ name: 'Анестезия' }).where('service_id', '=', caries).where('position', '=', 1).execute();
      expect(item).toMatchObject({ stage: 'Этап 2', tooth: '16, 15, 14', priceKop: 550_000, includes: ['Анестезия', 'Пломба'], pendingSince: expect.any(String) });
    });

    it('неверный зуб, чужая услуга и пустой этап не принимаются', async () => {
      const { planId } = await running();
      expect(await add(planId, caries, { tooth: '99' })).toMatchObject({ body: { code: 'VALIDATION' } });
      expect(await add(planId, planId)).toMatchObject({ body: { code: 'VALIDATION' } });
      expect(await doctor.post(`/plans/${planId}/stages`, { title: ' ' })).toMatchObject({ body: { code: 'VALIDATION' } });
    });

    it('подпись хранит смету снимком; изменение подписывается новой версией, прежняя не меняется', async () => {
      const { planId } = await running();
      const first = (await doctor.get(`/plans/${planId}/signed/1`)).body;
      expect(first).toMatchObject({ revision: 1, totalKop: 150_000, title: 'Лечение 36', doctorName: 'Орлова Тест', recordedBy: 'Орлова Т.', stages: [{ title: 'Этап 1', items: [{ code: 'Т-1', name: 'Консультация', priceKop: 150_000 }] }] });
      await add(planId, caries, { tooth: '36' });
      expect((await plan(planId)).status).toBe('agreed');
      expect((await agree(planId)).status).toBe(204);
      const p = await plan(planId);
      expect(p.signed.map((s: { totalKop: number }) => s.totalKop)).toEqual([150_000, 700_000]);
      expect(p.items.every((i: Item) => !i.pendingSince)).toBe(true);
      expect((await doctor.get(`/plans/${planId}/signed/1`)).body).toEqual(first);
      expect((await doctor.get(`/plans/${planId}/signed/3`)).status).toBe(404);
      expect(await agree(planId)).toMatchObject({ body: { code: 'INVALID_STATUS' } });
    });

    it('пустой план не подписать', async () => {
      const planId = await begin(await visit(await newPatient()), { newPlan: { title: 'Острая боль', urgent: true } });
      expect(await agree(planId)).toMatchObject({ body: { code: 'VALIDATION' } });
    });

    it('план изменился после печати: подпись не записывается', async () => {
      const { planId } = await running();
      await add(planId, caries);
      const { version } = await plan(planId);
      await add(planId, crown);
      expect(await doctor.post(`/plans/${planId}/agree`, { version })).toMatchObject({ status: 409, body: { code: 'VERSION_CONFLICT' } });
      expect((await plan(planId)).signed).toHaveLength(1);
    });

    it('одновременные подпись и новая услуга: неподписанное подписанным не становится', async () => {
      for (let k = 0; k < 5; k++) {
        const { planId } = await running();
        await add(planId, caries);
        const { version } = await plan(planId);
        const [signed] = await Promise.all([doctor.post(`/plans/${planId}/agree`, { version }), add(planId, crown)]);
        const p = await plan(planId);
        expect(p.items.find((i: Item) => i.serviceId === crown).pendingSince).toBeDefined();
        expect(p.signed).toHaveLength(signed.status === 204 ? 2 : 1);
      }
    });
  });

  // -------------------------------------------------------- ПЛН-06: только план

  describe('ПЛН-06: оказать можно только подписанное', () => {
    it('услуга не из плана, позиция чужого плана и подмена услуги не проходят', async () => {
      const a = await running();
      const b = await running();
      for (const s of [{ serviceId: caries }, of(b.item), { serviceId: caries, planItemId: a.item.id }]) expect(await close(a.id, [of(a.item), s])).toMatchObject({ body: { code: 'NOT_IN_PLAN' } });
      expect((await encounter(a.id)).appointment.status).toBe('in_chair');
    });

    it('добавленное в приёме ждёт подписи; после подписи закрывается по цене плана', async () => {
      const { id, planId, item } = await running();
      await add(planId, caries, { tooth: '36', appointmentId: id });
      const extra = (await plan(planId)).items.at(-1);
      expect(extra).toMatchObject({ addedOnVisit: { appointmentId: id }, pendingSince: expect.any(String) });
      expect(await close(id, [of(item), of(extra)])).toMatchObject({ body: { code: 'PLAN_NOT_AGREED' } });
      await agree(planId);
      expect((await close(id, [{ ...of(item) }, of(extra)])).status).toBe(204);
      const e = await encounter(id);
      expect(e.services.map((s: { priceKop: number }) => s.priceKop)).toEqual([150_000, 550_000]);
      expect(e.services[1]).toMatchObject({ includes: ['Анестезия', 'Пломба'], tooth: '36', source: 'plan', paidKop: 0 });
      expect(e.appointment).toMatchObject({ status: 'completed', payment: 'unpaid', dueKop: 700_000 });
      expect(e.plan).toMatchObject({ status: 'in_progress' });
      expect(e.plan.items.every((i: Item) => i.state === 'done')).toBe(true);
    });

    it('услуга другого вида вмешательства требует свой ИДС', async () => {
      const { id, planId } = await running();
      await add(planId, crown, { tooth: '36' });
      await agree(planId);
      expect(await close(id, [of((await plan(planId)).items.at(-1))])).toMatchObject({ body: { code: 'CONSENTS_MISSING' } });
    });

    it('позицию нельзя указать дважды и оказать повторно', async () => {
      const { id, planId, patientId, item } = await running();
      expect(await close(id, [of(item), of(item)])).toMatchObject({ body: { code: 'VALIDATION' } });
      expect((await close(id, [of(item)])).status).toBe(204);
      const second = await visit(patientId);
      await begin(second, { planId });
      expect(await close(second, [of(item)])).toMatchObject({ body: { code: 'VALIDATION' } });
    });

    it('двойное нажатие «Закрыть»: услуга оказана один раз', async () => {
      const { id, item } = await running();
      expect((await Promise.all([1, 2].map(() => close(id, [of(item)])))).map((r) => r.status).sort()).toEqual([204, 409]);
      expect((await encounter(id)).services).toHaveLength(1);
    });
  });

  // ------------------------------------------------------- ПЛН-07 и экстренный

  it('ПЛН-07: без лечения — только консультация, подпись плана не нужна', async () => {
    const id = await visit(await newPatient(), [caries]);
    const planId = await begin(id);
    await agree(planId);
    expect((await doctor.post(`/encounters/${id}/decline-treatment`)).status).toBe(204);
    expect((await doctor.post(`/encounters/${id}/decline-treatment`)).status).toBe(204);
    const signed = (await plan(planId)).items[0];
    for (const s of [of(signed), { serviceId: caries }]) expect(await close(id, [s])).toMatchObject({ body: { code: 'TREATMENT_DECLINED' } });
    expect((await plan(planId)).items).toHaveLength(1); // отказ ничего не оставил в плане
    expect((await close(id, [{ serviceId: consult }])).status).toBe(204);
    const e = await encounter(id);
    expect(e.appointment.treatmentDeclinedAt).toBeDefined();
    expect(e.plan.items.find((i: Item) => i.serviceId === consult)).toMatchObject({ stage: 'Консультация', state: 'done' });
    expect(e.plan.items.find((i: Item) => i.serviceId === consult).pendingSince).toBeUndefined();
  });

  it('экстренный приём без документов: причина обязательна и остаётся в приёме', async () => {
    const id = await visit(await newPatient([]), [consult]);
    expect(await start(id, { newPlan: { title: 'Травма' }, emergencyReason: 'коротко' })).toMatchObject({ body: { code: 'VALIDATION' } });
    const r = await start(id, { newPlan: { title: 'Травма' }, emergencyReason: 'Пациент без сознания' });
    expect(r.body.next).toBe('visit');
    await add(r.body.planId, crown, { appointmentId: id });
    const [item] = (await plan(r.body.planId)).items;
    expect((await close(id, [of(item)])).status).toBe(204);
    expect(await encounter(id)).toMatchObject({ appointment: { emergencyReason: 'Пациент без сознания' }, plan: { status: 'draft' } });
  });

  // ------------------------------------------------------------ дневник (ДНВ)

  it('черновик сохраняется, название диагноза — из справочника, после закрытия запись неизменна', async () => {
    const { id, item } = await running();
    const saved = await doctor.put(`/encounters/${id}`, diary({ objective: 'Осмотрено', treatment: '' }));
    expect(saved).toMatchObject({ status: 200, body: { savedAt: expect.any(String) } });
    expect((await encounter(id)).encounter).toMatchObject({ objective: 'Осмотрено', draftSavedAt: saved.body.savedAt, versions: 0, diagnoses: [{ code: 'K04.0', name: 'Пульпит', tooth: '36' }] });
    expect((await doctor.put(`/encounters/${id}`, diary({ diagnoses: [{ code: 'X99.9' }] }))).body.code).toBe('VALIDATION');
    for (const [p, detail] of [[{ diagnoses: [] }, 'Укажите диагноз по МКБ-10.'], [{ treatment: ' ' }, 'Заполните поле «Лечение».']] as const) expect((await close(id, [of(item)], p)).body.detail).toBe(detail);
    expect((await close(id, [])).body.code).toBe('VALIDATION');
    expect((await close(id, [of(item)], { treatment: 'Пломба' })).status).toBe(204);
    const { encounter: closed } = await encounter(id);
    expect(closed).toMatchObject({ treatment: 'Пломба', objective: '', versions: 1 });
    expect(closed.draftSavedAt).toBeUndefined();
    expect((await doctor.put(`/encounters/${id}`, diary())).body.code).toBe('INVALID_STATUS');
  });

  it('жалоба при записи — черновик дневника; закрытие приёма закрывает её и назначает повторный визит', async () => {
    const patientId = await newPatient();
    const id = await visit(patientId);
    await clinic.db.insertInto('patient_complaint').values({ patient_id: patientId, appointment_id: id, text: 'Болит зуб', created_by: admin.person.userId }).execute();
    const planId = await begin(id);
    expect((await encounter(id)).encounter.complaints).toBe('Болит зуб');
    await agree(planId);
    expect((await close(id, [of((await plan(planId)).items[0])], { recallWeeks: 2 })).status).toBe(204);
    expect((await admin.get(`/patients/${patientId}`)).body.markers).not.toContain('complaint');
    const recall = await clinic.db.selectFrom('recall_task').select(['doctor_id', sql<boolean>`due_date = current_date + 14 OR due_date = current_date + 15`.as('ok')]).where('patient_id', '=', patientId).execute();
    expect(recall).toEqual([{ doctor_id: doctor.person.employeeId, ok: true }]);
    const events = (await admin.get(`/patients/${patientId}/timeline`)).body;
    expect(events.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(['plan', 'visit']));
  });

  it('шаблоны дневника — только свои', async () => {
    await clinic.db.insertInto('text_snippet').values([
      { owner_id: doctor.person.employeeId, field: 'treatment', title: 'Мой', body: 'Текст' },
      { owner_id: other.person.employeeId, field: 'treatment', title: 'Чужой', body: 'Текст' },
    ]).execute();
    expect((await doctor.get('/directories/diary-snippets')).body).toEqual([{ title: 'Мой', field: 'treatment', text: 'Текст' }]);
  });

  // ------------------------------------------------------------ формула (ЗФ)

  it('ЗФ-02: состояния зубов в БД называются как на экране', async () => {
    const rows = await clinic.db.selectFrom('tooth_status').select(['code', 'name']).orderBy('sort_order').execute();
    expect(rows).toEqual(TOOTH_STATUS_ORDER.map((code) => ({ code, name: TOOTH_STATUS[code].name })));
  });

  it('ЗФ-05: формула — снимок плана, в идущем приёме — снимок приёма, при закрытии остаётся в нём', async () => {
    const { patientId, planId, id, item } = await running();
    const save = (p: object) => doctor.post('/dental-charts', { patientId, planId, teeth: { 36: 'C' }, ...p });
    const charts = async () => (await doctor.get(`/patients/${patientId}/dental-charts`)).body;
    await save({});
    await save({ teeth: { 36: 'I' } });
    expect(await charts()).toMatchObject([{ planId, teeth: { 36: 'I' } }]);
    expect(await charts()).toHaveLength(1);
    for (const p of [{ teeth: { 99: 'C' } }, { teeth: { 36: 'Z' } }]) expect((await save(p)).body.code).toBe('VALIDATION');
    expect((await save({ patientId: await newPatient() })).status).toBe(404);
    expect((await close(id, [of(item)])).status).toBe(204);
    expect(await charts()).toMatchObject([{ appointmentId: id, teeth: { 36: 'I' } }, { teeth: { 36: 'I' } }]);
    expect((await save({ appointmentId: id })).body.code).toBe('INVALID_STATUS');
  });

  // ---------------------------------------------------------------- передача

  it('управляющая передаёт план другому врачу: приём по нему начинает новый, а смета остаётся за прежним', async () => {
    const { id, planId, patientId, item } = await running();
    const before = await plan(planId);
    const transfer = (p: object = {}, c: Client = manager) => c.post(`/plans/${planId}/transfer`, { doctorId: other.person.employeeId, reason: 'Врач заболел', ...p });
    expect((await transfer({}, doctor)).body.code).toBe('PERMISSION_DENIED');
    expect((await transfer()).body.code).toBe('INVALID_STATUS');
    await close(id, [of(item)]);
    expect((await transfer({ reason: ' ' })).status).toBe(422);
    expect((await transfer({ doctorId: doctor.person.employeeId })).body.detail).toBe('План уже ведёт этот врач.');
    expect((await transfer({ doctorId: manager.person.employeeId })).status).toBe(404);
    expect((await transfer()).status).toBe(204);

    const after = await plan(planId);
    expect(after).toMatchObject({ doctorId: other.person.employeeId, agreedAt: before.agreedAt, signed: before.signed });
    expect((await doctor.get(`/plans/${planId}/signed/1`)).body.doctorName).toContain('Орлова');
    expect((await manager.get(`/patients/${patientId}/timeline`)).body.find((e: { type: string }) => e.type === 'plan').who).toContain('Орлова');
    expect((await logs(planId)).at(-1)!.summary).toMatch(/передан: Орлова.* → Жукова.*Врач заболел/);
    expect((await start(await visit(patientId), { planId })).body.code).toBe('NOT_TREATING_DOCTOR');
  });

  // ------------------------------------------------------------------ журнал

  it('журнал: начало, подпись, закрытие и просмотр записаны; диагноз и жалобы — нет', async () => {
    const { id, planId, item } = await running();
    await close(id, [of(item)], { treatment: 'Секретное лечение' });
    const { id: encounterId } = await clinic.db.selectFrom('encounter').select('id').where('appointment_id', '=', id).executeTakeFirstOrThrow();
    const own = await logs(encounterId);
    expect(own.map((l) => l.action)).toEqual(['create', 'update']);
    const all = [...own, ...(await logs(planId)), ...(await logs(id))];
    expect(all.some((l) => l.summary?.includes('подписал смету'))).toBe(true);
    expect(JSON.stringify(all)).not.toMatch(/Секретное|Пульпит|K04/);
    const reader = await clinic.as('doctor', 'Другой');
    await Promise.all([1, 2, 3].map(() => reader.get(`/encounters/${id}`)));
    expect((await logs(id)).filter((l) => l.action === 'view' && l.user_id === reader.person.userId)).toHaveLength(1);
  });
});
