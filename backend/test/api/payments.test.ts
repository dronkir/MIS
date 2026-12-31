import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';
import { setRegister } from '../../src/cli/manager';
import { type Client, describeApi } from '../support/app';
import { CashDesk, type Staff } from '../support/cash';

const card = (amountKop: number) => [{ kind: 'card', amountKop }];
const cash = (amountKop: number) => [{ kind: 'cash', amountKop }];
const advance = (amountKop: number) => ({ kind: 'advance', amountKop });
const ALL = 950_000;

/** Касса без подключённого АТОЛ: деньги, долги, скидки, смена. Печать чеков — fiscal.test.ts. */
describeApi('Касса (КСС)', (clinic) => {
  const desk = new CashDesk(clinic);
  const visit = async (patientId?: string) => {
    const p = patientId ?? (await desk.patient());
    return { patientId: p, id: await desk.closedVisit(p) };
  };
  const queue = async () => ((await desk.admin.get('/payments/queue')).body as { appointmentId: string }[]).map((q) => q.appointmentId);
  const attrs = (receipt: { lines: { attribute: string }[] }) => receipt.lines.map((l) => l.attribute);
  const paymentsOf = (patientId: string) => clinic.db.selectFrom('payment').selectAll().where('patient_id', '=', patientId).execute();

  beforeAll(async () => {
    await desk.prepare();
  });

  describe('смена (КСС-05)', () => {
    it('без открытой смены деньги не принимаются; вторую открыть нельзя', async () => {
      const { id, patientId } = await visit();
      expect((await desk.admin.get('/cash-shifts/current')).body).toEqual({ cashShift: null, fiscalOnline: false, gatewayOnline: false, registers: [{ roomId: desk.roomId, name: 'Кабинет Т', open: false, current: true }] });
      const replies = [await desk.pay(id, card(ALL)), await desk.admin.post('/payments/credit', { appointmentId: id }), await desk.advance(patientId, 100)];
      for (const r of replies) expect(r).toMatchObject({ status: 409, body: { code: 'CASH_SHIFT_CLOSED' } });
      const both = await Promise.all([desk.admin.post('/cash-shifts/open'), desk.manager.post('/cash-shifts/open')]);
      expect(both.map((r) => r.status).sort()).toEqual([204, 409]);
      expect((await desk.admin.get('/cash-shifts/current')).body.cashShift).toMatchObject({ open: true, number: 1, expired: false });
      expect((await desk.pay(id, card(ALL))).status).toBe(201);
    });

    it('смену не закрыть, пока пациент ждёт оплаты; итоги совпадают с операциями', async () => {
      const { id } = await visit();
      expect(await desk.admin.post('/cash-shifts/close', { number: 1 })).toMatchObject({ status: 409, body: { code: 'TO_PAY_NOT_EMPTY' } });
      await desk.pay(id, [...card(500_000), ...cash(450_000)]);
      expect((await desk.admin.get('/cash-shifts/current/totals')).body).toEqual({ number: 1, received: { cash: 450_000, card: ALL + 500_000, sbp: 0 }, refunded: { cash: 0, card: 0, sbp: 0 } });
      expect((await desk.admin.post('/cash-shifts/close', { number: 1 })).status).toBe(204);
      expect(await desk.admin.post('/cash-shifts/close', { number: 1 })).toMatchObject({ body: { code: 'CASH_SHIFT_CLOSED' } });
      expect((await desk.admin.post('/cash-shifts/open')).status).toBe(204);
      expect((await desk.admin.get('/cash-shifts/current')).body.cashShift.number).toBe(2);
    });

    it('в смене старше суток оплату не принять, но закрыть её можно даже с очередью', async () => {
      const { id } = await visit();
      await clinic.db.updateTable('cash_shift').set({ opened_at: sql<Date>`now() - interval '25 hours'` }).where('closed_at', 'is', null).execute();
      expect(await desk.pay(id, card(ALL))).toMatchObject({ body: { code: 'CASH_SHIFT_EXPIRED' } });
      expect((await desk.admin.post('/cash-shifts/close', { number: 2 })).status).toBe(204);
      await desk.admin.post('/cash-shifts/open');
      expect((await desk.pay(id, card(ALL))).status).toBe(201);
    });

    it('без кассы X-отчёт не печатается', async () => {
      expect(await desk.admin.post('/cash-shifts/x-report')).toMatchObject({ body: { code: 'KKT_OFFLINE' } });
    });
  });

  describe('оплата визита (КСС-01, КСС-04)', () => {
    it('закрытый приём попадает в очередь, но сегодняшнее неоплаченное ещё не долг', async () => {
      const { id, patientId } = await visit();
      expect(await queue()).toContain(id);
      expect(await desk.money(patientId)).toEqual({ debtKop: 0, advanceKop: 0 });
      expect((await desk.admin.get(`/appointments/${id}`)).body).toMatchObject({ payment: 'unpaid', dueKop: ALL });
      expect(await desk.ledgerGap(patientId)).toBe(0);
      // Назавтра это уже долг, даже если чек «в кредит» забыли пробить.
      await clinic.db.updateTable('rendered_service').set({ rendered_at: sql<Date>`now() - interval '1 day'` }).where('patient_id', '=', patientId).execute();
      expect(await desk.money(patientId)).toEqual({ debtKop: ALL, advanceKop: 0 });
      expect(await queue()).toContain(id);
    });

    it('полная оплата закрывает визит во всех экранах', async () => {
      const { id, patientId } = await visit();
      const r = await desk.pay(id, card(ALL));
      expect(r.body).toHaveLength(1);
      expect(attrs(r.body[0])).toEqual(['Полный расчёт', 'Полный расчёт']);
      expect(r.body[0]).toMatchObject({ status: 'needs_correction', refund: false, tenders: [{ method: 'card', amountKop: ALL }] });
      expect(await queue()).not.toContain(id);
      expect((await desk.admin.get(`/appointments/${id}`)).body).toMatchObject({ payment: 'paid', dueKop: 0 });
      expect((await desk.admin.get(`/plans?patientId=${patientId}`)).body[0].items.map((i: { paidKop: number }) => i.paidKop)).toEqual([790_000, 160_000]);
      expect((await desk.admin.get(`/patients/${patientId}/receipts`)).body).toHaveLength(1);
      expect((await desk.admin.get(`/patients/${patientId}/timeline`)).body).toContainEqual(expect.objectContaining({ type: 'payment', amountKop: ALL, who: expect.stringContaining('Иванова') }));
      expect(await desk.ledgerGap(patientId)).toBe(0);
    });

    it('часть оплаты: остаток сразу долг, позже гасится отдельным чеком', async () => {
      const { id, patientId } = await visit();
      expect(attrs((await desk.pay(id, cash(700_000))).body[0])).toEqual(['Частичный расчёт и кредит', 'Передача в кредит']);
      expect(await desk.money(patientId)).toEqual({ debtKop: 250_000, advanceKop: 0 });
      expect((await desk.admin.get(`/patients/${patientId}`)).body.markers).toContain('debt');
      expect((await desk.admin.get(`/appointments/${id}`)).body).toMatchObject({ payment: 'credited', dueKop: 250_000 });
      expect(await queue()).not.toContain(id);

      const next = await visit(patientId);
      const r = await desk.pay(next.id, card(ALL + 250_000));
      expect(r.body.map(attrs)).toEqual([['Полный расчёт', 'Полный расчёт'], ['Оплата кредита', 'Оплата кредита']]);
      expect(await desk.money(patientId)).toEqual({ debtKop: 0, advanceKop: 0 });
      expect(await desk.ledgerGap(patientId)).toBe(0);
    });

    it('ушёл не заплатив: один чек «Передача в кредит» и при двойном нажатии', async () => {
      const { id, patientId } = await visit();
      const both = await Promise.all([1, 2].map(() => desk.admin.post('/payments/credit', { appointmentId: id })));
      expect(both.map((r) => r.status)).toEqual([201, 201]);
      expect(both[0]!.body.id).toBe(both[1]!.body.id);
      expect(attrs(both[0]!.body)).toEqual(['Передача в кредит', 'Передача в кредит']);
      expect((await desk.admin.get(`/patients/${patientId}`)).body.markers).toContain('debt');
      expect(await desk.money(patientId)).toEqual({ debtKop: ALL, advanceKop: 0 });
      expect(attrs((await desk.pay(id, cash(ALL))).body[0])).toEqual(['Оплата кредита', 'Оплата кредита']);
      expect(await desk.admin.post('/payments/credit', { appointmentId: (await visit()).id })).toMatchObject({ status: 201 });
    });

    it('лишнее, пустое и чужое не проходит', async () => {
      const { id, patientId } = await visit();
      expect(await desk.pay(id, card(ALL + 1))).toMatchObject({ status: 409, body: { code: 'OVERPAY' } });
      for (const bad of [[], card(0), card(-5), card(1.5), [...card(1), ...card(2)], [{ kind: 'bitcoin', amountKop: 1 }]]) expect((await desk.pay(id, bad)).status).toBe(422);
      expect(await desk.pay(id, [advance(100)])).toMatchObject({ body: { code: 'DUE_CHANGED' } });
      expect(await desk.admin.post('/payments', { appointmentId: id, tenders: card(1), expectedDueKop: ALL })).toMatchObject({ status: 422 });
      expect(await desk.pay(id, card(1), { body: { eReceiptTo: 'chuzhoy@example.com' } })).toMatchObject({ status: 422 });
      expect(await paymentsOf(patientId)).toHaveLength(0);
    });
  });

  describe('защита от повторной оплаты', () => {
    it('тот же ключ, в том числе одновременно, возвращает прежние чеки', async () => {
      const { id, patientId } = await visit();
      const key = randomUUID();
      const body = { expectedDueKop: ALL };
      const all = await Promise.all([1, 2, 3].map(() => desk.pay(id, card(400_000), { key, body })));
      expect(all.map((r) => r.status)).toEqual([201, 201, 201]);
      expect(new Set(all.map((r) => r.body[0].id)).size).toBe(1);
      expect(await paymentsOf(patientId)).toHaveLength(1);
      expect(await desk.pay(id, card(100), { key, body })).toMatchObject({ status: 409, body: { code: 'IDEMPOTENCY_MISMATCH' } });
    });

    it('новый ключ после потерянного ответа: сумма на экране устарела, второй оплаты нет', async () => {
      const { id, patientId } = await visit();
      const body = { expectedDueKop: ALL };
      const both = await Promise.all([desk.pay(id, card(400_000), { body }), desk.pay(id, card(400_000), { body })]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(both.find((r) => r.status === 409)!.body).toMatchObject({ code: 'DUE_CHANGED', detail: expect.stringContaining('Возможно, оплата уже прошла') });
      expect(await paymentsOf(patientId)).toHaveLength(1);
    });

    it('то же для аванса и возврата', async () => {
      const patientId = await desk.patient();
      const key = randomUUID();
      const [a, b] = [await desk.advance(patientId, 300_000, 0, key), await desk.advance(patientId, 300_000, 0, key)];
      expect(b.body[0].id).toBe(a.body[0].id);
      expect(await desk.advance(patientId, 300_000, 0)).toMatchObject({ body: { code: 'DUE_CHANGED' } });
      const [p] = await desk.refundable(patientId);
      const body = { paymentId: p.paymentId, lines: [{ amountKop: 100_000 }], expectedLeftKop: 300_000 };
      const back = randomUUID();
      expect((await desk.refund(body, back)).status).toBe(201);
      expect((await desk.refund(body, back)).status).toBe(201);
      expect(await desk.refund(body)).toMatchObject({ body: { code: 'DUE_CHANGED' } });
      expect(await desk.money(patientId)).toEqual({ debtKop: 0, advanceKop: 200_000 });
    });
  });

  describe('аванс (КСС-02)', () => {
    it('зачитывается в услуги визита, долг им не гасится', async () => {
      const patientId = await desk.patient();
      expect(attrs((await desk.advance(patientId, 1_000_000)).body[0])).toEqual(['Аванс']);
      const { id } = await visit(patientId);
      expect(await desk.pay(id, [advance(1_000_000)])).toMatchObject({ body: { code: 'OVERPAY' } });
      const r = await desk.pay(id, [advance(790_000), { kind: 'cash', amountKop: 160_000 }]);
      expect(attrs(r.body[0])).toEqual(['Полный расчёт, зачёт предоплаты', 'Полный расчёт']);
      expect(r.body[0]).toMatchObject({ advanceKop: 790_000, tenders: [{ method: 'cash', amountKop: 160_000 }] });
      expect(await desk.money(patientId)).toEqual({ debtKop: 0, advanceKop: 210_000 });
      expect(await desk.ledgerGap(patientId)).toBe(0);
    });
  });

  describe('возврат (КСС-06)', () => {
    it('деньги идут тем же способом, цена снижается, нового долга нет', async () => {
      const { id, patientId } = await visit();
      await desk.pay(id, [...card(500_000), ...cash(450_000)]);
      const [p] = await desk.refundable(patientId);
      expect(p).toMatchObject({ leftKop: ALL, tenders: [{ kind: 'card', amountKop: 500_000 }, { kind: 'cash', amountKop: 450_000 }] });
      const line = p.lines[0];
      expect(await desk.refund({ paymentId: p.paymentId, lines: [{ renderedServiceId: line.renderedServiceId, amountKop: line.leftKop + 1 }], expectedLeftKop: ALL })).toMatchObject({ body: { code: 'OVER_REFUND' } });
      const r = await desk.refund({ paymentId: p.paymentId, lines: [{ renderedServiceId: line.renderedServiceId, amountKop: 600_000 }], expectedLeftKop: ALL });
      expect(r.body[0]).toMatchObject({ refund: true, tenders: [{ method: 'card', amountKop: 500_000 }, { method: 'cash', amountKop: 100_000 }] });
      expect(await desk.money(patientId)).toEqual({ debtKop: 0, advanceKop: 0 });
      expect((await desk.admin.get(`/appointments/${id}`)).body.payment).toBe('paid');
      expect((await desk.refundable(patientId))[0]).toMatchObject({ leftKop: 350_000, tenders: [{ kind: 'cash', amountKop: 350_000 }] });
      expect(await desk.ledgerGap(patientId)).toBe(0);
    });

    it('услуга, оплаченная авансом, возвращается на аванс', async () => {
      const patientId = await desk.patient();
      await desk.advance(patientId, ALL);
      const { id } = await visit(patientId);
      await desk.pay(id, [advance(ALL)]);
      const all = await desk.refundable(patientId);
      expect(all).toHaveLength(1); // сам аванс уже зачтён, возвращать по нему нечего
      const [p] = all;
      await desk.refund({ paymentId: p.paymentId, lines: [{ renderedServiceId: p.lines[1].renderedServiceId, amountKop: 160_000 }], expectedLeftKop: ALL });
      expect(await desk.money(patientId)).toEqual({ debtKop: 0, advanceKop: 160_000 });
      expect(await desk.ledgerGap(patientId)).toBe(0);
    });

    it('причина обязательна', async () => {
      expect((await desk.refund({ paymentId: randomUUID(), lines: [{ amountKop: 1 }], expectedLeftKop: 1, reason: ' ' })).status).toBe(422);
    });
  });

  describe('скидки (КСС-06)', () => {
    it('типовая: процент и предел задаёт управляющая, выключенная не действует', async () => {
      expect((await desk.manager.post('/directories/discounts', { name: 'Сотрудник', percent: 15, maxKop: 100_000 })).status).toBe(204);
      expect(await desk.manager.post('/directories/discounts', { name: 'Сотрудник', percent: 5 })).toMatchObject({ status: 422 });
      const [preset] = (await desk.admin.get('/directories/discounts')).body;
      const { id, patientId } = await visit();
      const r = await desk.pay(id, card(850_000), { body: { discountId: preset.id } });
      expect(r.body[0].lines.map((l: { amountKop: number }) => l.amountKop)).toEqual([690_000, 160_000]);
      expect((await desk.admin.get(`/appointments/${id}`)).body).toMatchObject({ payment: 'paid', dueKop: 0 });
      expect((await desk.admin.get(`/plans?patientId=${patientId}`)).body[0].items[0]).toMatchObject({ priceKop: 790_000, paidKop: 690_000, discountKop: 100_000 });
      expect(await desk.ledgerGap(patientId)).toBe(0);
      await desk.manager.patch(`/directories/discounts/${preset.id}`, { active: false });
      expect(await desk.pay((await visit()).id, card(1), { body: { discountId: preset.id } })).toMatchObject({ body: { code: 'DISCOUNT_NOT_ALLOWED' } });
    });

    it('разовая: без согласия управляющей не применяется, на другой визит не переносится', async () => {
      const { id } = await visit();
      const ask = { appointmentId: id, percent: 10, reason: 'Долго ждал' };
      const { requestId } = (await desk.admin.post('/discount-requests', ask)).body;
      expect(await desk.admin.post('/discount-requests', ask)).toMatchObject({ body: { code: 'INVALID_STATUS' } });
      expect(await desk.pay(id, card(1), { body: { discountId: requestId } })).toMatchObject({ body: { code: 'DISCOUNT_NOT_ALLOWED' } });
      expect((await desk.manager.get('/discount-requests')).body).toMatchObject([{ id: requestId, percent: 10, reason: 'Долго ждал', visitDueKop: ALL }]);
      expect((await desk.manager.post(`/discount-requests/${requestId}/decision`, { approve: true })).status).toBe(204);
      expect(await desk.manager.post(`/discount-requests/${requestId}/decision`, { approve: false })).toMatchObject({ body: { code: 'INVALID_STATUS' } });
      expect((await desk.context(id)).discountRequest).toMatchObject({ status: 'approved', percent: 10, decidedBy: expect.stringContaining('Громова') });
      expect(await desk.pay((await visit()).id, card(1), { body: { discountId: requestId } })).toMatchObject({ body: { code: 'DISCOUNT_NOT_ALLOWED' } });
      expect((await desk.pay(id, card(855_000), { body: { discountId: requestId } })).status).toBe(201);
      const [r] = await clinic.db.selectFrom('rendered_service as r').innerJoin('encounter as e', 'e.id', 'r.encounter_id').select(['r.discount_by', 'r.discount_comment']).where('e.appointment_id', '=', id).execute();
      expect(r).toEqual({ discount_by: desk.manager.person.userId, discount_comment: 'Разовая: Долго ждал' });
    });
  });

  describe('права', () => {
    it('оператор КЦ к деньгам не допущен', async () => {
      const c = await clinic.as('operator');
      const { id, patientId } = await visit();
      const replies = [
        await c.get('/payments/queue'),
        await c.get(`/appointments/${id}/payment`),
        await desk.pay(id, card(1), { client: c }),
        await c.post('/payments/credit', { appointmentId: id }),
        await c.post('/payments/advance', {}),
        await c.post('/cash-shifts/open'),
        await c.post('/cash-shifts/close', { number: 1 }),
        await c.get('/cash-shifts/current/totals'),
        await c.get('/fiscal/receipts/problems'),
        await c.post('/discount-requests', {}),
        await c.get(`/patients/${patientId}/refundable`),
      ];
      expect(replies.map((r) => r.status)).toEqual(replies.map(() => 403));
      expect((await c.get('/cash-shifts/current')).body.cashShift.cashier).toBe('');
      expect((await c.get(`/patients/${patientId}/receipts`)).status).toBe(200);
    });

    it('врач принимает наличные, но не возвращает деньги и не согласует скидки', async () => {
      const c = await clinic.as('doctor');
      const { id, patientId } = await visit();
      expect((await desk.pay(id, [{ kind: 'cash', amountKop: ALL }], { client: c })).status).toBe(201);
      expect((await c.get(`/patients/${patientId}/refundable`)).status).toBe(403);
      expect((await c.get('/discount-requests')).status).toBe(403);
    });

    it('касса ассистенту закрыта (решение 30.12)', async () => {
      const c = await clinic.as('assistant');
      const { id, patientId } = await visit();
      expect((await desk.pay(id, [{ kind: 'cash', amountKop: ALL }], { client: c })).status).toBe(403);
      for (const p of ['/payments/queue', '/discount-requests', `/patients/${patientId}/refundable`]) expect((await c.get(p)).status, p).toBe(403);
    });

    it('администратор не возвращает деньги, не заводит и не согласует скидки', async () => {
      const replies = [
        await desk.refund({ paymentId: randomUUID(), lines: [{ amountKop: 1 }], expectedLeftKop: 1 }, randomUUID(), desk.admin),
        await desk.admin.post('/directories/discounts', { name: 'Моя', percent: 50 }),
        await desk.admin.get('/discount-requests'),
        await desk.admin.post(`/discount-requests/${randomUUID()}/decision`, { approve: true }),
      ];
      expect(replies.map((r) => r.status)).toEqual([403, 403, 403, 403]);
    });

    it('другая клиника не видит визит, пациента и чеки', async () => {
      const { id, patientId } = await visit();
      const [c2] = await clinic.db.insertInto('clinic').values({ name: 'Другая', legal_name: 'ООО', inn: '1', address: 'М' }).returning('id').execute();
      const s = await clinic.as('manager', 'Чужая');
      await clinic.db.updateTable('employee').set({ clinic_id: c2!.id }).where('id', '=', s.person.employeeId).execute();
      const c = await clinic.login(s.person.login);
      for (const p of [`/appointments/${id}/payment`, `/patients/${patientId}/receipts`, `/patients/${patientId}/refundable`]) expect((await c.get(p)).status, p).toBe(404);
      expect((await c.get('/payments/queue')).body).toEqual([]);
      expect((await desk.pay(id, card(1), { client: c, body: { expectedDueKop: ALL } })).status).toBe(404);
    });
  });

  describe('кассы в кабинетах', () => {
    const status = async (c: Client) => (await c.get('/cash-shifts/current')).body;
    let second: string;
    let helper: Staff;

    beforeAll(async () => {
      // Соседний кабинет не должен отвечать за визиты прошлых проверок.
      await clinic.db.updateTable('rendered_service').set({ credited_at: sql<Date>`now()` }).where('credited_at', 'is', null).execute();
      second = await desk.room('Кабинет У');
      await desk.register(second);
      helper = await clinic.as('admin', 'Белова');
    });

    it('касс несколько: пока своя не выбрана, деньги не принять', async () => {
      const { id } = await visit();
      expect((await status(helper)).registers).toMatchObject([{ name: 'Кабинет Т', open: true, current: false }, { name: 'Кабинет У', open: false, current: false }]);
      expect((await status(helper)).cashShift).toBeNull();
      expect(await desk.pay(id, cash(ALL), { client: helper })).toMatchObject({ status: 409, body: { code: 'REGISTER_NOT_CHOSEN' } });
      expect(await helper.post('/cash-shifts/open')).toMatchObject({ body: { code: 'REGISTER_NOT_CHOSEN' } });
      expect((await helper.put('/cash-shifts/register', { roomId: randomUUID() })).status).toBe(404);
      expect((await (await clinic.as('operator')).put('/cash-shifts/register', { roomId: second })).status).toBe(403);
      await desk.admin.put('/cash-shifts/register', { roomId: desk.roomId });
      expect((await desk.pay(id, cash(ALL))).status).toBe(201);
    });

    it('у каждой своя смена и деньги; закрыть мешают только визиты своего кабинета', async () => {
      expect((await helper.put('/cash-shifts/register', { roomId: second })).status).toBe(204);
      const { number } = (await status(desk.admin)).cashShift;
      const before = (await desk.admin.get('/cash-shifts/current/totals')).body;
      expect((await helper.post('/cash-shifts/open')).status).toBe(204);
      expect((await status(helper)).cashShift.number).toBe(number + 1);

      const first = await visit();
      const own = await desk.closedVisit(await desk.patient(), undefined, second);
      expect((await desk.admin.get('/payments/queue')).body).toMatchObject([{ appointmentId: first.id, roomId: desk.roomId }, { appointmentId: own, roomId: second }]);
      expect(await helper.post('/cash-shifts/close', { number: number + 1 })).toMatchObject({ body: { code: 'TO_PAY_NOT_EMPTY' } });
      await desk.pay(own, cash(ALL), { client: helper });
      expect((await helper.get('/cash-shifts/current/totals')).body.received.cash).toBe(ALL);
      expect((await desk.admin.get('/cash-shifts/current/totals')).body).toEqual(before);
      // Чужую смену по номеру не закрыть, свою можно, хотя в первом кабинете ещё ждут оплаты.
      expect(await helper.post('/cash-shifts/close', { number })).toMatchObject({ body: { code: 'CASH_SHIFT_CLOSED' } });
      expect((await helper.post('/cash-shifts/close', { number: number + 1 })).status).toBe(204);
      expect(await desk.admin.post('/cash-shifts/close', { number })).toMatchObject({ body: { code: 'TO_PAY_NOT_EMPTY' } });
      await desk.pay(first.id, card(ALL));
      expect((await desk.admin.post('/cash-shifts/close', { number })).status).toBe(204);
    });

    it('две кассы открывают смену одновременно и получают разные номера', async () => {
      expect((await Promise.all([desk.admin.post('/cash-shifts/open'), helper.post('/cash-shifts/open')])).map((r) => r.status)).toEqual([204, 204]);
      const numbers = [(await status(desk.admin)).cashShift.number, (await status(helper)).cashShift.number];
      expect(Math.abs(numbers[0] - numbers[1])).toBe(1);
    });

    it('выбор живёт на рабочем месте, а без него касса берётся из графика', async () => {
      const other = await clinic.login(helper.person.login);
      expect((await status(other)).registers.some((r: { current: boolean }) => r.current)).toBe(false);
      const { today } = await clinic.db.selectNoFrom(sql<string>`(now() AT TIME ZONE 'Europe/Moscow')::date`.as('today')).executeTakeFirstOrThrow();
      const month = `${today.slice(0, 8)}01`;
      await clinic.db.insertInto('roster_month').values({ clinic_id: clinic.clinicId, month }).onConflict((c) => c.doNothing()).execute();
      await clinic.db.insertInto('roster_entry').values({ clinic_id: clinic.clinicId, month, layer: 'current', employee_id: helper.person.employeeId, date: today, kind: 'work', position: 'assistant', from_min: 540, to_min: 1200, room_id: desk.roomId }).execute();
      expect((await status(other)).registers).toMatchObject([{ current: true }, { current: false }]);
      expect((await status(helper)).registers).toMatchObject([{ current: false }, { current: true }]);
    });

    it('визит в кабинете без кассы держит обе смены', async () => {
      const bare = await desk.room('Кабинет Ф');
      const id = await desk.closedVisit(await desk.patient(), undefined, bare);
      for (const c of [desk.admin, helper]) expect(await c.post('/cash-shifts/close', { number: (await status(c)).cashShift.number })).toMatchObject({ body: { code: 'TO_PAY_NOT_EMPTY' } });
      expect((await desk.pay(id, card(ALL), { client: helper })).status).toBe(201);
    });

    it('кассы настраивает консоль: убрать нельзя, пока смена открыта или чеки не пробиты', async () => {
      await expect(setRegister(clinic.db, 'Кабинет У', 'off')).rejects.toThrow('сначала закройте смену');
      await helper.post('/cash-shifts/close', { number: (await status(helper)).cashShift.number });
      await expect(setRegister(clinic.db, 'Кабинет У', 'off')).rejects.toThrow('непробитые чеки');
      await expect(setRegister(clinic.db, 'Кабинет У', 'касса')).rejects.toThrow('Адрес кассы');
      await expect(setRegister(clinic.db, 'Нет такого', 'none')).rejects.toThrow('нет');
      expect(await setRegister(clinic.db, 'Кабинет Ф', 'http://10.0.0.5:16732')).toContain('http://10.0.0.5:16732');
      expect((await status(helper)).registers).toHaveLength(3);
      await setRegister(clinic.db, 'Кабинет Ф', 'off');
      expect((await status(helper)).registers).toHaveLength(2);
    });
  });
});
