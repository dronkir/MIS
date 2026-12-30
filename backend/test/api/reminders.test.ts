import { sql } from 'kysely';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RoleCode } from '../../src/modules/auth/permissions';
import { DEFAULTS, RULE_CODES } from '../../src/modules/notifications/reminder-rules';
import { ReminderQueue } from '../../src/modules/notifications/queue.service';
import { RepliesService } from '../../src/modules/notifications/replies.service';
import { type Client, describeApi, type TestPerson } from '../support/app';
import { FakeGateway } from '../support/fake-gateway';

const HOUR = 3_600_000;
/** Пояс, в котором сейчас около полудня: иначе ночью тесты попадали бы в тихие часы. */
const zone = (hour: number) => {
  const offset = ((hour - new Date().getUTCHours() + 35) % 24) - 11;
  return offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
};

describeApi('Напоминания (НПМ, ДНВ-07)', (clinic) => {
  const gateway = new FakeGateway();
  let admin: Client & { person: TestPerson };
  let manager: Client & { person: TestPerson };
  let doctor: TestPerson;
  let n = 0;

  const tick = () => clinic.app.get(ReminderQueue).tick();
  const settings = (p: object = {}) => ({ quietFrom: DEFAULTS.quietFrom, quietTo: DEFAULTS.quietTo, rules: RULE_CODES.map((code) => ({ code, ...DEFAULTS.rules[code] })), ...p });
  const setZone = (timezone: string) => clinic.db.updateTable('clinic').set({ timezone }).execute();

  const patient = async (consent = true, phone = `+7 921 000-${String(++n).padStart(4, '0')}`) => {
    const r = await admin.post('/patients', { lastName: `Тестов${n}`, firstName: 'Олег', phone, birthDate: '1990-05-05', force: true });
    if (consent) await admin.post(`/patients/${r.body.id}/documents`, { kind: 'reminders_consent', action: 'sign' });
    return { id: r.body.id as string, phone: phone.replace(/[ -]/g, '') };
  };
  /** Визит через hours часов, записанный agoH часов назад. */
  const visit = async (patientId: string, hours: number, agoH = 72, status: 'booked' | 'completed' = 'booked') => {
    const room = await clinic.db.insertInto('room').values({ clinic_id: clinic.clinicId, code: `r${++n}`, name: 'Кабинет' }).returning('id').executeTakeFirstOrThrow();
    const d = await clinic.person('doctor', 'Орлова');
    const start = new Date(Date.now() + hours * HOUR);
    const { id } = await clinic.db
      .insertInto('appointment')
      .values({ clinic_id: clinic.clinicId, patient_id: patientId, doctor_id: d.employeeId, room_id: room.id, status, created_at: new Date(Date.now() - agoH * HOUR), period: sql<string>`tstzrange(${start}, ${new Date(start.getTime() + HOUR / 2)})` })
      .returning('id')
      .executeTakeFirstOrThrow();
    return id;
  };
  const move = (id: string, hours: number) => {
    const start = new Date(Date.now() + hours * HOUR);
    return clinic.db.updateTable('appointment').set({ period: sql<string>`tstzrange(${start}, ${new Date(start.getTime() + HOUR / 2)})` }).where('id', '=', id).execute();
  };
  const recall = async (patientId: string, dueInDays: number) =>
    (
      await clinic.db
        .insertInto('recall_task')
        .values({ patient_id: patientId, doctor_id: doctor.employeeId, note: 'Врач назначил повторный визит через 2 нед.', created_at: sql<Date>`now() - interval '14 days'`, due_date: sql<string>`(now() AT TIME ZONE (SELECT timezone FROM clinic LIMIT 1))::date + ${dueInDays}::int` })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
  const rows = (appointmentId: string) => clinic.db.selectFrom('notification').selectAll().where('appointment_id', '=', appointmentId).orderBy('created_at').execute();
  const sentTo = (phone: string) => gateway.sent.filter((m) => m.to === phone).map((m) => m.text);
  const reply = (from: string, text: string) => clinic.app.get(RepliesService).receive(from, text);
  const get = async (id: string) => (await admin.get(`/appointments/${id}`)).body;
  const day = async (plus: number) => {
    const r = await sql<{ d: string }>`SELECT ((now() AT TIME ZONE timezone)::date + ${plus}::int) AS d FROM clinic LIMIT 1`.execute(clinic.db);
    return r.rows[0]!.d;
  };

  beforeAll(async () => {
    admin = await clinic.as('admin', 'Белова');
    manager = await clinic.as('manager', 'Громова');
    doctor = await clinic.person('doctor', 'Орлова');
    (clinic.app.get(ReminderQueue) as unknown as { gateway: FakeGateway }).gateway = gateway;
  });
  beforeEach(async () => {
    gateway.mode = 'ok';
    await setZone(zone(12));
    expect((await manager.put('/notifications/settings', settings())).status).toBe(204);
  });

  describe('Доступ', () => {
    it.each<[RoleCode, boolean, boolean]>([['admin', true, false], ['operator', true, false], ['manager', true, true], ['doctor', false, false], ['assistant', false, false]])('%s', async (role, calls, setup) => {
      const c = await clinic.as(role);
      const id = await recall((await patient()).id, 0);
      const expected = (ok: boolean, code: number) => (ok ? code : 403);
      expect((await c.get('/recalls')).status).toBe(expected(calls, 200));
      expect((await c.post(`/recalls/${id}/attempts`, { outcome: 'no_answer' })).status).toBe(expected(calls, 204));
      expect((await c.get('/notifications')).status).toBe(expected(setup, 200));
      expect((await c.get('/notifications/settings')).status).toBe(expected(setup, 200));
      expect((await c.put('/notifications/settings', settings())).status).toBe(expected(setup, 204));
      expect((await c.post(`/patients/${(await patient()).id}/reminders/stop`)).status).toBe(expected(role !== 'operator' && role !== 'assistant', 204));
    });

    it('чужая клиника не видна', async () => {
      const other = await clinic.db.insertInto('clinic').values({ name: 'Другая', legal_name: 'ООО', inn: '1', address: 'x' }).returning('id').executeTakeFirstOrThrow();
      const p = await patient();
      const id = await recall(p.id, 0);
      await clinic.db.updateTable('patient').set({ clinic_id: other.id }).where('id', '=', p.id).execute();
      expect((await admin.get('/recalls')).body.map((r: { id: string }) => r.id)).not.toContain(id);
      expect((await admin.post(`/recalls/${id}/attempts`, { outcome: 'no_answer' })).status).toBe(404);
    });
  });

  describe('Настройки', () => {
    it('сохраняются, старые и новые значения в журнале действий', async () => {
      const next = settings({ quietFrom: '21:00' });
      next.rules[0] = { ...next.rules[0]!, value: 30 };
      expect((await manager.put('/notifications/settings', next)).status).toBe(204);
      const s = (await manager.get('/notifications/settings')).body;
      expect(s).toMatchObject({ quietFrom: '21:00', quietTo: '09:00' });
      expect(s.rules[0]).toMatchObject({ code: 'visit_24h', name: 'Напоминание о визите', value: 30 });
      const log = await clinic.db.selectFrom('audit_log').select('diff').where('entity', '=', 'reminder_settings').orderBy('id', 'desc').limit(1).executeTakeFirst();
      expect(log?.diff).toEqual({ quietFrom: ['22:00', '21:00'], 'visit_24h.value': [24, 30] });
    });

    it('не принимает диагноз в шаблоне, сутки без тихих часов и второе напоминание раньше первого', async () => {
      const bad = (code: string, p: object) => settings({ rules: settings().rules.map((r) => (r.code === code ? { ...r, ...p } : r)) });
      const replies = await Promise.all(
        [bad('visit_24h', { template: '{имя}, {диагноз}' }), bad('recall', { template: 'Ждём {дата}' }), bad('visit_24h', { template: ' ' }), bad('visit_24h', { value: 2 }), bad('visit_2h', { value: 13 }), bad('recall', { value: 0 }), settings({ quietTo: '22:00' }), settings({ rules: settings().rules.slice(1) })].map((b) => manager.put('/notifications/settings', b)),
      );
      expect(replies.map((r) => r.body?.code)).toEqual(replies.map(() => 'VALIDATION'));
    });
  });

  describe('Очередь', () => {
    it('первое напоминание уходит один раз, без услуг, и видно в журнале', async () => {
      const p = await patient();
      const id = await visit(p.id, 23);
      await Promise.all([tick(), tick()]);
      await tick();
      expect(sentTo(p.phone)).toHaveLength(1);
      expect(sentTo(p.phone)[0]).toMatch(/^Олег, напоминаем о визите \d\d\.\d\d в \d\d:\d\d, врач Орлова Т\. Адрес: Москва\. Ответьте: 1/);
      const [entry] = (await manager.get('/notifications')).body;
      expect(entry).toMatchObject({ patientName: `Тестов${p.phone.slice(-4).replace(/^0+/, '')} О.`, kind: 'Напоминание о визите', channel: 'sms', status: 'sent' });
      gateway.inbox.push({ kind: 'delivery', messageId: `m-${(await rows(id))[0]!.id}`, delivered: true });
      await tick();
      expect((await rows(id))[0]!.status).toBe('delivered');
      expect((await admin.get('/cash-shifts/current')).body.gatewayOnline).toBe(true);
    });

    it('два исполнителя не отправят одно и то же дважды', async () => {
      const p = await patient();
      await visit(p.id, 23);
      const q = clinic.app.get(ReminderQueue) as unknown as { round(): Promise<void> };
      await Promise.all([q.round(), q.round(), q.round()]);
      expect(sentTo(p.phone)).toHaveLength(1);
    });

    it('за два часа — второе напоминание, первое после него не догоняет', async () => {
      const p = await patient();
      const id = await visit(p.id, 1.5);
      await tick();
      expect(sentTo(p.phone)).toEqual([expect.stringContaining('ждём вас сегодня')]);
      expect(await rows(id)).toHaveLength(1);
    });

    it('ещё рано, только что записали, уже просит отменить — не отправляем', async () => {
      const [a, b, c] = [await patient(), await patient(), await patient()];
      await visit(a.id, 30);
      await visit(b.id, 20, 1);
      const asked = await visit(c.id, 20);
      await clinic.db.updateTable('appointment').set({ cancel_requested_at: sql<Date>`now()` }).where('id', '=', asked).execute();
      await tick();
      expect([a, b, c].flatMap((p) => sentTo(p.phone))).toEqual([]);
    });

    it('после переноса напоминает о новом времени', async () => {
      const p = await patient();
      const id = await visit(p.id, 20);
      await tick();
      await move(id, 22);
      await tick();
      await tick();
      expect(sentTo(p.phone)).toHaveLength(2);
    });

    it('без подписанного согласия и после отказа не отправляет, в журнале отметка', async () => {
      const [a, b] = [await patient(false), await patient()];
      await clinic.db.updateTable('patient').set({ notify_channel: 'sms' }).where('id', '=', a.id).execute();
      expect((await admin.post(`/patients/${b.id}/reminders/stop`)).status).toBe(204);
      expect((await admin.get(`/patients/${b.id}`)).body.patient.reminderChannel).toBeNull();
      const ids = [await visit(a.id, 20), await visit(b.id, 20), await visit(b.id, 1.5)];
      await tick();
      expect([...sentTo(a.phone), ...sentTo(b.phone)]).toEqual([]);
      expect((await rows(ids[0]!)).map((r) => [r.status, r.channel])).toEqual([['skipped_opt_out', null]]);
      expect((await manager.get('/notifications')).body[0].status).toBe('opted_out');
      // Подписал заново в тот же день — напоминания вернулись.
      await admin.post(`/patients/${b.id}/documents`, { kind: 'reminders_consent', action: 'sign' });
      expect((await admin.get(`/patients/${b.id}`)).body.patient.reminderChannel).toBe('sms');
    });

    it('ночью ждёт утра', async () => {
      await setZone(zone(3));
      const p = await patient();
      const id = await visit(p.id, 20);
      await clinic.db
        .insertInto('notification')
        .values({ clinic_id: clinic.clinicId, patient_id: p.id, appointment_id: id, visit_start: sql<Date>`(SELECT lower(period) FROM appointment WHERE id = ${id})`, template_code: 'visit_24h', channel: 'sms', send_after: sql<Date>`now()`, expires_at: sql<Date>`now() + interval '10 hours'` })
        .execute();
      await tick();
      expect(sentTo(p.phone)).toEqual([]);
      await setZone(zone(12));
      await tick();
      expect(sentTo(p.phone)).toHaveLength(1);
    });

    it('обрыв связи: повторит, а отменённый за это время визит не напомнит', async () => {
      const [a, b] = [await patient(), await patient()];
      const ids = [await visit(a.id, 20), await visit(b.id, 20)];
      gateway.mode = 'drops';
      await tick();
      expect((await admin.get('/cash-shifts/current')).body.gatewayOnline).toBe(false);
      gateway.mode = 'offline';
      await tick();
      gateway.mode = 'ok';
      await admin.post(`/appointments/${ids[1]}/status`, { to: 'cancelled', version: 1, reason: 'Другое' });
      await clinic.db.updateTable('notification').set({ send_after: sql<Date>`now()` }).where('status', '=', 'scheduled').execute();
      await tick();
      expect([sentTo(a.phone).length, sentTo(b.phone).length]).toEqual([1, 0]);
      expect((await rows(ids[1]!))[0]!.status).toBe('cancelled');
    });

    it('городской номер, отказ шлюза и опоздание видны как «не доставлено» с причиной', async () => {
      const land = await patient(true, '+7 495 100-20-30');
      await visit(land.id, 20);
      await tick();
      expect((await manager.get('/notifications')).body[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('не мобильный') });
      gateway.mode = 'refuses';
      await visit((await patient()).id, 20);
      await tick();
      expect((await manager.get('/notifications')).body[0]).toMatchObject({ status: 'failed', error: 'Номер в чёрном списке.' });
      gateway.mode = 'drops';
      const late = await visit((await patient()).id, 20);
      await tick();
      await clinic.db.updateTable('notification').set({ expires_at: sql<Date>`now()` }).where('appointment_id', '=', late).execute();
      await tick();
      expect((await rows(late))[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('Не успели') });
    });
  });

  describe('Ответ пациента', () => {
    const asked = async (phone?: string) => {
      const p = await patient(true, phone);
      const id = await visit(p.id, 20);
      await tick();
      return { ...p, visitId: id };
    };

    it('«1» подтверждает визит от имени пациента', async () => {
      const p = await asked();
      expect(await reply(p.phone.replace('+7', '8'), ' 1.')).toBe('confirmed');
      const a = await get(p.visitId);
      expect(a).toMatchObject({ status: 'confirmed', confirmedAt: expect.any(String) });
      expect(a.confirmedBy).toBeUndefined();
      expect(await clinic.db.selectFrom('appointment_history').select(['channel', 'changed_by', 'new_status']).where('appointment_id', '=', p.visitId).execute()).toEqual([{ channel: 'sms', changed_by: null, new_status: 'confirmed' }]);
      expect((await manager.get('/notifications')).body[0].status).toBe('confirmed');
    });

    it('«2» просит отменить: визит стоит, решает сотрудник; передумал — «1» снимает просьбу', async () => {
      const p = await asked();
      expect(await reply(p.phone, '2')).toBe('cancel_request');
      expect(await get(p.visitId)).toMatchObject({ status: 'booked', cancelRequestedAt: expect.any(String) });
      expect(await reply(p.phone, '1')).toBe('confirmed');
      expect((await get(p.visitId)).cancelRequestedAt).toBeUndefined();
      expect(await reply(p.phone, '2')).toBe('cancel_request');
      expect((await admin.post(`/appointments/${p.visitId}/cancel-request`, { accept: true })).status).toBe(204);
      expect(await reply(p.phone, '1')).toBe('no_visit');
      expect((await get(p.visitId)).status).toBe('cancelled');
    });

    it('просьбы видны списком на любой срок вперёд, пока сотрудник не ответил', async () => {
      const far = await visit((await patient()).id, 24 * 50);
      const past = await visit((await patient()).id, -48);
      await clinic.db.updateTable('appointment').set({ cancel_requested_at: sql<Date>`now()` }).where('id', 'in', [far, past]).execute();
      const ids = async () => (await admin.get('/appointments/cancel-requests')).body.map((a: { id: string }) => a.id);
      expect(await ids()).toContain(far);
      expect(await ids()).not.toContain(past);
      expect((await admin.post(`/appointments/${far}/cancel-request`, { accept: false })).status).toBe(204);
      expect(await ids()).not.toContain(far);
      expect((await (await clinic.as('doctor')).get('/appointments/cancel-requests')).status).toBe(403);
    });

    it('ответ о прежнем времени после переноса не действует', async () => {
      const p = await asked();
      await move(p.visitId, 40);
      expect(await reply(p.phone, '1')).toBe('no_visit');
      expect((await get(p.visitId)).status).toBe('booked');
    });

    it('семья на одном номере: каждый ответ относится к своему вопросу', async () => {
      const a = await asked('+7 921 555-00-01');
      const b = await asked('+7 921 555-00-01');
      await reply(a.phone, '1');
      expect([(await get(a.visitId)).status, (await get(b.visitId)).status]).toEqual(['booked', 'confirmed']);
      await reply(a.phone, '1');
      expect((await get(a.visitId)).status).toBe('confirmed');
    });

    it('непонятный текст и чужой номер ничего не меняют, «стоп» отписывает', async () => {
      const p = await asked();
      expect(await reply(p.phone, 'опоздаю на 1 час')).toBe('unknown');
      expect(await reply('+79990009999', '1')).toBe('no_visit');
      gateway.inbox.push({ kind: 'reply', from: p.phone, text: 'СТОП' });
      await tick();
      expect((await admin.get(`/patients/${p.id}`)).body.patient.reminderChannel).toBeNull();
      expect((await get(p.visitId)).status).toBe('booked');
    });
  });

  describe('Позвонить', () => {
    const listed = async (id: string) => (await admin.get('/recalls')).body.find((r: { id: string }) => r.id === id);

    it('в списке, когда срок наступил и пациент не записан; отменил запись — вернулся', async () => {
      const p = await patient();
      const [due, future] = [await recall(p.id, 0), await recall((await patient()).id, 1)];
      expect(await listed(due)).toMatchObject({ patientId: p.id, patientPhone: p.phone, reason: 'Врач назначил повторный визит через 2 нед.', dueDate: await day(0), attempts: [] });
      expect(await listed(future)).toBeUndefined();
      const a = await visit(p.id, 48);
      expect(await listed(due)).toBeUndefined();
      await admin.post(`/appointments/${a}/status`, { to: 'cancelled', version: 1, reason: 'Другое' });
      expect(await listed(due)).toBeDefined();
      await visit(p.id, -24, 72, 'completed');
      expect(await listed(due)).toBeUndefined();
    });

    it('недозвон остаётся, перезвон уходит до своей даты, отказ требует причину и закрывает', async () => {
      const p = await patient();
      const id = await recall(p.id, 0);
      const log = (body: object) => admin.post(`/recalls/${id}/attempts`, body);
      expect((await log({ outcome: 'no_answer' })).status).toBe(204);
      expect((await listed(id)).attempts).toMatchObject([{ outcome: 'no_answer', by: 'Белова Т.' }]);
      const bad = [await log({ outcome: 'declined' }), await log({ outcome: 'declined', note: ' ' }), await log({ outcome: 'call_later' }), await log({ outcome: 'call_later', nextDate: await day(0) }), await log({ outcome: 'позже' })];
      expect(bad.map((r) => r.body.code)).toEqual(bad.map(() => 'VALIDATION'));
      expect((await log({ outcome: 'call_later', nextDate: await day(3), note: 'после 18:00' })).status).toBe(204);
      expect(await listed(id)).toBeUndefined();
      expect((await log({ outcome: 'declined', note: 'Лечится в другой клинике' })).status).toBe(204);
      expect((await log({ outcome: 'no_answer' })).body.code).toBe('INVALID_STATUS');
      const audit = await clinic.db.selectFrom('audit_log').select('summary').where('entity_id', '=', id).orderBy('id').execute();
      expect(audit.map((a) => a.summary)).toEqual(['не дозвонились', 'просит перезвонить', 'отказался'].map((x) => `звонок о повторном визите: ${x}`));
    });

    it('НПМ-04: через день после срока уходит сообщение, но не тому, кто просил перезвонить', async () => {
      const [a, b, c] = [await patient(), await patient(), await patient()];
      await recall(a.id, -1);
      const later = await recall(b.id, -1);
      await recall(c.id, -30);
      await admin.post(`/recalls/${later}/attempts`, { outcome: 'call_later', nextDate: await day(2) });
      await tick();
      await tick();
      expect(sentTo(a.phone)).toEqual([expect.stringContaining('рекомендовал повторный визит')]);
      expect([...sentTo(b.phone), ...sentTo(c.phone)]).toEqual([]);
    });
  });
});
