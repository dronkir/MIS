import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';
import { ShiftsService } from '../../src/modules/roster/shifts.service';
import { type Client, describeApi, type TestPerson } from '../support/app';

/**
 * Сценарии повторяют web/src/data/mock/roster.test.ts. Сервер живёт по настоящим часам, поэтому месяцы
 * считаются от сегодняшнего дня. Каждый сценарий берёт свой месяц, чтобы не зависеть от соседей.
 */
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' }).format(new Date());
const monthAt = (step: number) => {
  const [y, m] = TODAY.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1 + step, 1)).toISOString().slice(0, 7);
};
const utc = (date: string, h: number) => new Date(`${date}T${String(h).padStart(2, '0')}:00:00+03:00`).toISOString();

describeApi('График и табель (ГРФ)', (clinic) => {
  let manager: Client & { person: TestPerson };
  let assistant: Client & { person: TestPerson };
  let r1: string;
  let r2: string;
  let next = 1;
  let phone = 0;
  const newMonth = () => monthAt(++next);

  beforeAll(async () => {
    manager = await clinic.as('manager', 'Громова');
    assistant = await clinic.as('assistant', 'Белкина');
    const rooms = await clinic.db
      .insertInto('room')
      .values([1, 2].map((n) => ({ clinic_id: clinic.clinicId, code: String(n), name: `Кабинет ${n}`, sort_order: n })))
      .returning('id')
      .execute();
    [r1, r2] = rooms.map((r) => r.id) as [string, string];
  });

  const work = (from: number, to: number, roomId?: string) => ({ kind: 'work', shifts: [{ from: from * 60, to: to * 60, roomId }] });
  const SICK = { cell: { kind: 'sick' }, reason: 'Болезнь' };
  const view = async (month: string, who: Client = manager) => (await who.get(`/rosters/${month}`)).body;
  const row = async (month: string, id: string) => (await view(month)).rows.find((r: { employeeId: string }) => r.employeeId === id);
  const change = (month: string, employeeId: string, days: number[], p: object, who: Client = manager) =>
    who.post(`/rosters/${month}/changes`, { employeeId, dates: days.map((d) => `${month}-${String(d).padStart(2, '0')}`), ...p });
  const ok = async (r: Promise<{ status: number; body: unknown }>) => {
    const { status, body } = await r;
    expect(status, JSON.stringify(body)).toBeLessThan(300);
    return body;
  };
  const approve = async (month: string, who: Client = manager) => who.post(`/rosters/${month}/approve`, { version: (await view(month)).period.version });
  /** Утверждённый месяц: врач работает 10-го и 11-го с 9 до 15 в первом кабинете. */
  const approved = async () => {
    const month = newMonth();
    const doctor = await clinic.person('doctor', 'Орлова');
    await ok(change(month, doctor.employeeId, [10, 11], { cell: work(9, 15, r1) }));
    await ok(approve(month));
    return { month, id: doctor.employeeId, day: `${month}-10` };
  };
  const visit = async (doctorId: string, day: string, h: number, roomId = r1) => {
    const patient = await clinic.db
      .insertInto('patient')
      .values({ clinic_id: clinic.clinicId, last_name: 'Пациентов', first_name: 'Тест', birth_date: '1990-01-01', phone: `+7999${String(++phone).padStart(7, '0')}` })
      .returning('id')
      .executeTakeFirstOrThrow();
    await clinic.db
      .insertInto('appointment')
      .values({ clinic_id: clinic.clinicId, patient_id: patient.id, doctor_id: doctorId, room_id: roomId, period: sql<string>`tstzrange(${utc(day, h)}, ${utc(day, h + 1)})` })
      .execute();
  };
  const shifts = (day: string) => clinic.app.get(ShiftsService, { strict: false }).list(clinic.clinicId, day, day);

  describe('Права', () => {
    it.each(['admin', 'operator', 'doctor'] as const)('%s не видит и не меняет график', async (role) => {
      const c = await clinic.as(role);
      const month = monthAt(1);
      const replies = await Promise.all([c.get(`/rosters/${month}`), change(month, manager.person.employeeId, [1], { cell: null }, c), c.post(`/rosters/${month}/approve`, { version: 0 })]);
      expect(replies.map((r) => r.body.code)).toEqual(replies.map(() => 'PERMISSION_DENIED'));
    });

    it('ассистент составляет черновик, но не утверждает и не меняет табель; причин не видит', async () => {
      const month = newMonth();
      const { employeeId } = await clinic.person('doctor', 'Орлова');
      await ok(change(month, employeeId, [10], { cell: work(9, 15, r1) }, assistant));
      expect(await approve(month, assistant)).toMatchObject({ status: 403, body: { code: 'PERMISSION_DENIED' } });
      await ok(approve(month));
      expect(await change(month, employeeId, [10], SICK, assistant)).toMatchObject({ status: 403, body: { code: 'PERMISSION_DENIED' } });
      await ok(change(month, employeeId, [10], SICK));
      expect((await view(month)).corrections).toHaveLength(1);
      const seen = await view(month, assistant);
      expect(seen.rows.length).toBeGreaterThan(0);
      expect(seen.corrections).toEqual([]);
      const audit = await clinic.db.selectFrom('audit_log').select(['action', 'summary']).where('entity', '=', 'roster').where('entity_id', '=', month).orderBy('id').execute();
      expect(audit.map((a) => a.action)).toEqual(['roster.update', 'roster.approve', 'timesheet.correct']);
      expect(JSON.stringify(audit)).not.toContain('Болезнь');
    });

    it('чужая клиника не видна и не меняется', async () => {
      const other = await clinic.db.insertInto('clinic').values({ name: 'Другая', legal_name: 'ООО', inn: '1', address: 'x' }).returning('id').executeTakeFirstOrThrow();
      const foreign = await clinic.db.insertInto('employee').values({ clinic_id: other.id, last_name: 'Чужой', first_name: 'Т', position: 'admin' }).returning('id').executeTakeFirstOrThrow();
      const room = await clinic.db.insertInto('room').values({ clinic_id: other.id, code: '1', name: 'Чужой кабинет' }).returning('id').executeTakeFirstOrThrow();
      const month = newMonth();
      expect((await change(month, foreign.id, [1], { cell: work(9, 15) })).status).toBe(404);
      const { employeeId } = await clinic.person('doctor', 'Свой');
      expect((await change(month, employeeId, [1], { cell: work(9, 15, room.id) })).body.detail).toBe('Кабинет не найден.');
      expect((await manager.get('/directories/rooms')).body).toEqual([{ id: r1, name: 'Кабинет 1' }, { id: r2, name: 'Кабинет 2' }]);
    });
  });

  describe('Черновик графика', () => {
    it('меняется без причины, не попадает в журнал изменений и не открывает запись', async () => {
      const month = newMonth();
      const { employeeId } = await clinic.person('doctor', 'Орлова');
      expect(await ok(change(month, employeeId, [10, 11], { cell: work(9, 15, r1) }))).toEqual({ changed: 2 });
      await ok(change(month, employeeId, [11], { cell: null }));
      const v = await view(month);
      expect(v.period).toEqual({ month, status: 'draft', version: 2 });
      expect(v.corrections).toEqual([]);
      expect(await row(month, employeeId)).toMatchObject({ plan: {}, positionText: 'Врач, терапевт' });
      expect((await row(month, employeeId)).days).toEqual({ [`${month}-10`]: { kind: 'work', position: 'doctor', shifts: [{ from: 540, to: 900, roomId: r1 }] } });
      expect(await shifts(`${month}-10`)).toEqual([]);
    });

    it('после утверждения становится табелем и открывает запись', async () => {
      const { month, id, day } = await approved();
      const v = await view(month);
      expect(v.period).toMatchObject({ status: 'approved', approvedBy: 'Громова Т.', approvedAt: expect.any(String) });
      const r = await row(month, id);
      expect(Object.keys(r.plan)).toHaveLength(2);
      expect(r.plan).toEqual(r.days);
      expect(await shifts(day)).toEqual([{ doctorId: id, roomId: r1, start: utc(day, 9), end: utc(day, 15) }]);
      expect((await approve(month)).body.code).toBe('ALREADY_APPROVED');
    });

    it('нельзя утвердить пустой месяц и то, что изменилось после просмотра', async () => {
      const month = newMonth();
      expect(await manager.post(`/rosters/${month}/approve`, { version: 0 })).toMatchObject({ status: 422, body: { code: 'VALIDATION' } });
      await ok(change(month, assistant.person.employeeId, [10], { cell: work(9, 15) }));
      expect((await manager.post(`/rosters/${month}/approve`, { version: 0 })).body.code).toBe('VERSION_CONFLICT');
    });

    it('два врача не попадают в один кабинет, а если занят хоть один день, не меняется ни один', async () => {
      const month = newMonth();
      const [a, b] = [await clinic.person('doctor', 'Орлова'), await clinic.person('doctor', 'Белов')];
      await ok(change(month, a.employeeId, [10], { cell: work(9, 15, r1) }));
      const r = await change(month, b.employeeId, [20, 10], { cell: work(14, 20, r1) });
      expect(r).toMatchObject({ status: 409, body: { code: 'ROOM_TAKEN', detail: expect.stringContaining('Орлова Т. работает в нём 9–15') } });
      expect((await row(month, b.employeeId)).days).toEqual({});
      await ok(change(month, b.employeeId, [10], { cell: work(15, 20, r1) }));
    });

    it('два врача, поставленные в один кабинет одновременно: проходит один', async () => {
      const month = newMonth();
      const [a, b] = [await clinic.person('doctor', 'Орлова'), await clinic.person('doctor', 'Белов')];
      const replies = await Promise.all([a, b].map((p) => change(month, p.employeeId, [10], { cell: work(9, 15, r1) })));
      expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
    });

    it('после смены должности те же часы можно поставить заново и утвердить месяц', async () => {
      const month = newMonth();
      const input = { lastName: 'Щукина', firstName: 'Юлия', position: 'admin', phone: '+7 900 000-66-01' };
      const { id } = (await manager.post('/employees', input)).body;
      await ok(change(month, id, [10], { cell: work(9, 15) }));
      await ok(manager.patch(`/employees/${id}`, { ...input, position: 'operator' }));
      expect((await approve(month)).body.code).toBe('POSITION_CHANGED');
      await ok(change(month, id, [10], { cell: work(9, 15) }));
      await ok(approve(month));
    });

    it('врач из графика остаётся врачом: сменить должность нельзя даже по черновику', async () => {
      const month = newMonth();
      const input = { lastName: 'Ветрова', firstName: 'Анна', position: 'doctor', specialty: 'терапевт', phone: '+7 900 000-66-02' };
      const { id } = (await manager.post('/employees', input)).body;
      await ok(change(month, id, [10], { cell: work(9, 15, r1) }));
      expect((await manager.patch(`/employees/${id}`, { ...input, position: 'admin' })).body.code).toBe('HAS_HISTORY');
    });

    it('не проходит неверный ввод', async () => {
      const month = newMonth();
      const { employeeId: d } = await clinic.person('doctor', 'Орлова');
      const [a, b, c] = [work(9, 15, r1), work(14, 20, r1), work(20, 21, r1)].map((x) => x.shifts[0]);
      const details = [
        await change(month, d, [10], { cell: work(9, 15) }),
        await change(month, d, [10], { cell: work(8, 15, r1) }),
        await change(month, d, [10], { cell: work(15, 9, r1) }),
        await change(month, d, [10], { cell: { kind: 'work', shifts: [{ from: 541, to: 900, roomId: r1 }] } }),
        await change(month, d, [10], { cell: { kind: 'work', shifts: [a, b] } }),
        await change(month, d, [10], { cell: { kind: 'work', shifts: [a, b, c] } }),
        await change(month, d, [10], { cell: { kind: 'work' } }),
        await change(month, d, [10], { cell: { kind: 'no_show' } }),
        await change(month, d, [10], { cell: { kind: 'party' } }),
        await change(month, d, [10], {}),
        await change(month, d, [], { cell: null }),
        await change(month, d, [32], { cell: null }),
        await manager.get('/rosters/2027-13'),
      ].map((r) => [r.status, r.body.detail]);
      expect(details).toEqual([
        'Укажите кабинет: без него к врачу нельзя записать пациента.',
        'Врач принимает в часы работы клиники, с 9:00 до 22:00.',
        'Проверьте время: начало раньше конца, шаг 15 минут.',
        'Проверьте время: начало раньше конца, шаг 15 минут.',
        'Интервалы работы пересекаются.',
        'В дне может быть один или два интервала работы.',
        'В дне может быть один или два интервала работы.',
        'Неявку нельзя поставить на будущий день.',
        'Выберите вид отсутствия.',
        'Укажите смену, отсутствие или выходной.',
        'Выберите хотя бы один день.',
        'День не относится к этому месяцу.',
        'Проверьте месяц.',
      ].map((text) => [422, text]));
    });
  });

  describe('Табель', () => {
    it('без причины не меняется; «Другое» требует пояснения', async () => {
      const { month, id, day } = await approved();
      for (const p of [{}, { reason: 'просто так' }, { reason: 'Увольнение' }, { reason: 'Другое', comment: ' ' }]) {
        expect((await change(month, id, [10], { cell: null, ...p })).body.code).toBe('REASON_REQUIRED');
      }
      expect((await row(month, id)).days[day]).toBeDefined();
    });

    it('изменение хранит было, стало, причину и автора, а план остаётся прежним; повтор не создаёт записи', async () => {
      const { month, id, day } = await approved();
      const before = (await row(month, id)).days[day];
      await ok(change(month, id, [10], { ...SICK, comment: 'Больничный лист' }));
      const r = await row(month, id);
      expect(r.plan[day]).toEqual(before);
      expect(r.days[day]).toEqual({ kind: 'sick' });
      expect(await shifts(day)).toEqual([]);
      expect((await change(month, id, [10], SICK)).body.code).toBe('NO_CHANGES');
      await ok(change(month, id, [10], { cell: null, reason: 'Ошибка в графике' }));
      const { corrections } = await view(month);
      expect(corrections).toHaveLength(2);
      expect(corrections[0]).toMatchObject({ before: { kind: 'sick' }, after: null });
      expect(corrections[1]).toMatchObject({ employeeId: id, date: day, before, after: { kind: 'sick' }, reason: 'Болезнь', comment: 'Больничный лист', who: 'Громова Т.' });
    });

    it('снятая смена закрывает запись, а о записанных пациентах предупреждает', async () => {
      const { month, id, day } = await approved();
      await visit(id, day, 10);
      expect(await change(month, id, [10], SICK)).toMatchObject({ status: 409, body: { code: 'VISITS_AFFECTED', details: { visits: 1 } } });
      const untouched = await view(month);
      expect(untouched).toMatchObject({ strandedVisits: [], corrections: [] });
      expect(await shifts(day)).toHaveLength(1);
      await ok(change(month, id, [10], { ...SICK, confirmVisits: true }));
      expect((await view(month)).strandedVisits).toEqual([{ id: expect.any(String), start: utc(day, 10), patientName: 'Пациентов Т.', doctorName: 'Орлова Т.' }]);
    });

    it('замена врача: заболевшего сняли, коллега встал в его кабинет', async () => {
      const { month, id, day } = await approved();
      const colleague = await clinic.person('doctor', 'Новиков');
      await ok(change(month, id, [10], SICK));
      const both = { kind: 'work', shifts: [...work(16, 22, r2).shifts, ...work(9, 15, r1).shifts] };
      await ok(change(month, colleague.employeeId, [10], { cell: both, reason: 'Замена коллеги' }));
      expect((await shifts(day)).map((s) => [s.doctorId, s.roomId])).toEqual([[colleague.employeeId, r1], [colleague.employeeId, r2]]);
      const service = clinic.app.get(ShiftsService, { strict: false });
      const at = (h: number, to: number) => clinic.db.transaction().execute((trx) => service.doctorInRoom(trx, clinic.clinicId, r1, utc(day, h), utc(day, to)));
      expect(await at(10, 11)).toBe(colleague.employeeId);
      expect(await at(14, 16)).toBeNull();
    });

    it('новый сотрудник добавляется в утверждённый месяц с причиной, план у него пустой', async () => {
      const { month } = await approved();
      const { employeeId } = await clinic.person('admin', 'Рыбаков');
      await ok(change(month, employeeId, [12], { cell: work(16, 22, r1), reason: 'Новый сотрудник' }));
      expect(await row(month, employeeId)).toMatchObject({ plan: {}, days: { [`${month}-12`]: { kind: 'work', position: 'admin', shifts: [{ from: 960, to: 1320 }] } } });
    });
  });

  it('увольнение: будущие смены сняты с причиной, идущая закончилась сейчас, прошлое можно исправить', async () => {
    const [past, current, future, draft] = [monthAt(-1), TODAY.slice(0, 7), newMonth(), newMonth()];
    const today = Number(TODAY.slice(8));
    const { employeeId: id } = await clinic.person('admin', 'Иванова');
    const allDay = { cell: work(0, 24) };
    for (const [month, day] of [[past, 5], [current, today], [future, 5], [draft, 5]] as const) await ok(change(month, id, [day], allDay));
    for (const month of [past, current, future]) await ok(approve(month));

    await ok(manager.post(`/employees/${id}/dismiss`, { reason: 'По собственному желанию' }));
    expect((await row(past, id)).days[`${past}-05`].shifts).toEqual([{ from: 0, to: 1440 }]);
    const worked = (await row(current, id)).days[TODAY]?.shifts[0].to ?? 0;
    expect(worked).toBeLessThan(1440);
    expect(await row(future, id)).toMatchObject({ days: {}, plan: { [`${future}-05`]: { kind: 'work' } }, dismissedAt: TODAY });
    expect((await view(future)).corrections[0]).toMatchObject({ employeeId: id, after: null, reason: 'Увольнение', who: 'Громова Т.' });
    expect(await row(draft, id)).toBeUndefined();

    expect((await change(future, id, [6], { ...allDay, reason: 'Ошибка в графике' })).body.code).toBe('DISMISSED');
    await ok(change(past, id, [5], { cell: work(9, 14), reason: 'Ошибка в графике' }));
  });
});
