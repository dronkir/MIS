import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { FiscalService } from '../../src/modules/fiscal/fiscal.service';
import { describeApi } from '../support/app';
import { CashDesk } from '../support/cash';
import { FakeAtol } from '../support/fake-atol';

const atol = new FakeAtol();
const url = await atol.listen();
// СНО читается при сборке приложения, поэтому задаётся до него.
process.env.ATOL_TAXATION = 'usnIncome';
afterAll(() => atol.close());

const ALL = 950_000;

/** Очередь чеков на поддельном Web-сервере ДТО. С настоящей ККТ это ещё не проверено. */
describeApi('Чеки АТОЛ (КСС-04, КСС-05, КСС-07)', (clinic) => {
  const desk = new CashDesk(clinic);
  const visit = async () => desk.closedVisit(await desk.patient());
  const problems = async () => (await desk.admin.get('/fiscal/receipts/problems')).body as { id: string; inProgress: boolean; error?: string }[];
  const punch = (id: string) => desk.admin.post(`/fiscal/receipts/${id}/correction`);
  const last = () => atol.tape.at(-1)!.request.at(-1)!;
  /** Очередь работает и сама, по таймеру; в тестах её подталкиваем. */
  const tick = () => (clinic.app.get(FiscalService) as unknown as { tick(): Promise<void> }).tick();
  const age = () => clinic.db.updateTable('fiscal_receipt').set({ created_at: sql<Date>`now() - interval '3 minutes'` }).where('status', 'in', ['pending', 'sent']).execute();

  beforeAll(async () => {
    await desk.prepare(url);
    expect((await desk.admin.post('/cash-shifts/open')).status).toBe(204);
  });
  beforeEach(() => {
    atol.mode = 'ok';
  });

  it('смена открыта и на кассе', async () => {
    expect(last()).toMatchObject({ type: 'openShift', operator: { name: expect.stringContaining('Иванова') } });
    expect((await desk.admin.get('/cash-shifts/current')).body.fiscalOnline).toBe(true);
    expect(await clinic.db.selectFrom('cash_shift').select('fn_shift_number').executeTakeFirst()).toEqual({ fn_shift_number: 7 });
  });

  it('частичная оплата: признаки, суммы и кредит в задании кассы', async () => {
    const r = await desk.pay(await visit(), [{ kind: 'card', amountKop: 500_000 }, { kind: 'cash', amountKop: 300_050 }]);
    expect(r.body[0].status).toBe('done');
    expect(last()).toMatchObject({
      type: 'sell',
      taxationType: 'usnIncome',
      items: [
        { name: 'Лечение каналов', price: 7900, quantity: 1, amount: 7900, paymentMethod: 'fullPayment', paymentObject: 'service', tax: { type: 'none' } },
        { name: 'Анестезия', amount: 1600, paymentMethod: 'partialPayment' },
      ],
      payments: [{ type: 'electronically', sum: 5000 }, { type: 'cash', sum: 3000.5 }, { type: 'credit', sum: 1499.5 }],
      total: 9500,
    });
  });

  it('аванс, зачёт, возврат и электронный чек', async () => {
    const p = await desk.patient();
    await desk.advance(p, ALL);
    expect(last()).toMatchObject({ items: [{ name: 'Аванс', paymentMethod: 'advance', paymentObject: 'payment' }], payments: [{ type: 'cash', sum: 9500 }] });
    const { phone } = (await desk.admin.get(`/patients/${p}`)).body.patient;
    await desk.pay(await desk.closedVisit(p), [{ kind: 'advance', amountKop: ALL }], { body: { eReceiptTo: phone } });
    expect(last()).toMatchObject({ electronically: true, clientInfo: { emailOrPhone: phone }, payments: [{ type: 'prepaid', sum: 9500 }] });
    const [x] = await desk.refundable(p);
    await desk.refund({ paymentId: x.paymentId, lines: [{ renderedServiceId: x.lines[0].renderedServiceId, amountKop: 100_000 }], expectedLeftKop: ALL });
    expect(last()).toMatchObject({ type: 'sellReturn', total: 1000, payments: [{ type: 'prepaid', sum: 1000 }] });
  });

  it('врач отправляет электронный чек на телефон пациента, не видя его', async () => {
    const id = await visit();
    const doctor = await clinic.as('doctor');
    const ctx = (await doctor.get(`/appointments/${id}/payment`)).body;
    expect(ctx.appointment.patientPhone).toBe('');
    expect(await desk.pay(id, [{ kind: 'card', amountKop: ALL }], { client: doctor, body: { eReceiptTo: 'email' } })).toMatchObject({ status: 422 });
    expect((await desk.pay(id, [{ kind: 'card', amountKop: ALL }], { client: doctor, body: { eReceiptTo: 'sms' } })).status).toBe(201);
    expect(last()).toMatchObject({ electronically: true, clientInfo: { emailOrPhone: expect.stringMatching(/^\+7\d{10}$/) } });
  });

  it('ответ кассы потерялся: чек вышел один раз, система узнаёт о нём сама', async () => {
    const id = await visit();
    const before = atol.tape.length;
    atol.mode = 'lost-reply';
    const key = randomUUID();
    const body = { expectedDueKop: ALL };
    const r = await desk.pay(id, [{ kind: 'card', amountKop: ALL }], { key, body });
    expect(r).toMatchObject({ status: 201, body: [{ status: 'pending' }] });
    expect(await problems()).toMatchObject([{ id: r.body[0].id, inProgress: true }]);
    atol.mode = 'ok';
    await tick();
    expect((await desk.pay(id, [{ kind: 'card', amountKop: ALL }], { key, body })).body[0]).toMatchObject({ id: r.body[0].id, status: 'done' });
    expect(atol.tape).toHaveLength(before + 1);
    expect(await problems()).toEqual([]);
  });

  it('касса молчит долго, а чек напечатан: коррекция не пробивается', async () => {
    const before = atol.tape.length;
    atol.mode = 'lost-reply';
    const { body } = await desk.pay(await visit(), [{ kind: 'cash', amountKop: ALL }]);
    await age();
    await tick();
    expect(await problems()).toMatchObject([{ inProgress: false, error: expect.stringContaining('неизвестно') }]);
    expect(await punch(body[0].id)).toMatchObject({ body: { code: 'KKT_OFFLINE' } });
    atol.mode = 'ok';
    expect((await punch(body[0].id)).status).toBe(204);
    expect(await problems()).toEqual([]);
    expect(atol.tape).toHaveLength(before + 1);
    expect(last().type).toBe('sell');
  });

  it('касса недоступна: оплата сохранена, потом один чек коррекции (КСС-07)', async () => {
    const id = await visit();
    const before = atol.tape.length;
    atol.mode = 'offline';
    const { body } = await desk.pay(id, [{ kind: 'cash', amountKop: ALL }]);
    expect((await desk.admin.get(`/appointments/${id}`)).body.payment).toBe('paid');
    await age();
    await tick();
    atol.mode = 'ok';
    const both = await Promise.all([punch(body[0].id), punch(body[0].id)]);
    expect(both.filter((r) => r.status === 204).length).toBeGreaterThanOrEqual(1);
    await tick();
    expect(atol.tape).toHaveLength(before + 1);
    expect(last()).toMatchObject({ type: 'sellCorrection', correctionType: 'self', correctionBaseDate: expect.stringMatching(/^\d{4}\.\d{2}\.\d{2}$/), total: 9500 });
    expect(await problems()).toEqual([]);
    expect((await punch(body[0].id)).status).toBe(204); // коррекция уже напечатана, второй не будет
    expect(atol.tape).toHaveLength(before + 1);
  });

  it('кончилась бумага: отказ виден, очередь идёт дальше', async () => {
    atol.mode = 'no-paper';
    const { body } = await desk.pay(await visit(), [{ kind: 'cash', amountKop: ALL }]);
    expect(body[0].status).toBe('needs_correction');
    expect(await problems()).toMatchObject([{ id: body[0].id, error: 'Нет бумаги' }]);
    expect((await punch(body[0].id)).status).toBe(204); // бумаги всё ещё нет
    expect(await problems()).toMatchObject([{ id: body[0].id, inProgress: false }]);
    atol.mode = 'ok';
    expect((await desk.pay(await visit(), [{ kind: 'cash', amountKop: ALL }])).body[0].status).toBe('done');
    expect((await punch(body[0].id)).status).toBe(204);
    expect(await problems()).toEqual([]);
  });

  it('касса соседнего кабинета печатает, пока эта не на связи', async () => {
    const next = new FakeAtol();
    const roomId = await desk.room('Кабинет Н');
    await desk.register(roomId, await next.listen());
    const helper = await clinic.as('assistant', 'Белова');
    await helper.put('/cash-shifts/register', { roomId });
    await helper.post('/cash-shifts/open');
    await desk.admin.put('/cash-shifts/register', { roomId: desk.roomId });
    atol.mode = 'offline';
    const waiting = (await desk.pay(await visit(), [{ kind: 'cash', amountKop: ALL }])).body[0];
    const printed = (await desk.pay(await visit(), [{ kind: 'cash', amountKop: ALL }], { client: helper })).body[0];
    expect([waiting.status, printed.status]).toEqual(['pending', 'done']);
    expect(next.tape.map((j) => j.request[0]!.type)).toEqual(['openShift', 'sell']);
    expect((await helper.get('/cash-shifts/current')).body.fiscalOnline).toBe(true);
    expect((await desk.admin.get('/cash-shifts/current')).body.fiscalOnline).toBe(false);
    // Коррекцию пробивает та касса, где лежат деньги, кто бы ни нажал кнопку.
    await age();
    await tick();
    atol.mode = 'ok';
    expect((await helper.get('/fiscal/receipts/problems')).body).toMatchObject([{ id: waiting.id, registerName: 'Кабинет Т' }]);
    expect((await helper.post(`/fiscal/receipts/${waiting.id}/correction`)).status).toBe(204);
    expect(last().type).toBe('sellCorrection');
    expect(next.tape).toHaveLength(2);
    next.close();
  });

  it('закрытие смены печатает Z-отчёт и сохраняет его', async () => {
    expect((await desk.admin.post('/cash-shifts/x-report')).status).toBe(204);
    expect(last().type).toBe('reportX');
    atol.mode = 'offline';
    await desk.pay(await visit(), [{ kind: 'cash', amountKop: ALL }]);
    expect(await desk.admin.post('/cash-shifts/close', { number: 1 })).toMatchObject({ body: { code: 'RECEIPTS_IN_PROGRESS' } });
    atol.mode = 'ok';
    await tick();
    expect((await desk.admin.post('/cash-shifts/close', { number: 1 })).status).toBe(204);
    expect(atol.tape.at(-1)!.request.map((x) => x.type)).toEqual(['getShiftTotals', 'closeShift']);
    expect((await clinic.db.selectFrom('cash_shift').select('z_report').where('number', '=', 1).executeTakeFirstOrThrow()).z_report).toMatchObject([{ shiftTotals: { shiftNumber: 7 } }, { fiscalParams: { shiftNumber: 7 } }]);
  });
});
