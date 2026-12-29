import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';
import type { FinanceDto } from '../../src/modules/finance/finance.dto';
import { type Client, describeApi } from '../support/app';
import { CashDesk } from '../support/cash';
import { day, Store } from '../support/store';

const REASON = { reason: 'ошибка' };
type Place = 'till' | 'cash' | 'transit' | 'bank';

describeApi('Финансы (ФИН)', (clinic) => {
  const store = new Store(clinic);
  const desk = new CashDesk(clinic);
  let manager: Client;
  const account = {} as Record<Place, string>;

  const view = async (): Promise<FinanceDto> => (await manager.get('/finance')).body;
  const balance = async (place: Place) => (await view()).accounts.find((a) => a.kind === place)!.balanceKop;
  const send = (p: object, key: string = randomUUID(), c = manager) =>
    c.send('POST', '/finance/operations', { kind: 'expense', date: day(0), accountId: account.bank, amountKop: 10_000, category: 'Реклама', ...p }, { 'idempotency-key': key });
  /** Проводит и отдаёт операцию: свежая — первая среди внесённых вручную. */
  const make = async (p: object) => {
    const r = await send(p);
    if (r.status !== 204) throw new Error(JSON.stringify(r.body));
    const { id } = await clinic.db.selectFrom('fin_operation').select('id').where('transfer_id', 'is', null).orderBy('seq', 'desc').limit(1).executeTakeFirstOrThrow();
    return (await view()).operations.find((o) => o.id === id)!;
  };
  const income = (p: object = {}) => make({ kind: 'income', category: 'Взнос собственника', amountKop: 10_000_000, ...p });
  const cancel = (id: string, reason = 'ошибка') => manager.post(`/finance/operations/${id}/cancel`, { reason });

  beforeAll(async () => {
    await store.prepare();
    await desk.prepare();
    ({ manager } = store);
    await clinic.db.updateTable('books').set({ start_date: day(-60) }).execute();
    for (const a of (await view()).accounts) account[a.kind] = a.id;
    await desk.admin.post('/cash-shifts/open');
  });

  describe('доступ', () => {
    it.each(['admin', 'operator', 'doctor', 'assistant'] as const)('%s не видит и не меняет финансы', async (role) => {
      const c = await clinic.as(role);
      const id = randomUUID();
      const replies = [
        await c.get('/finance'),
        await send({}, randomUUID(), c),
        await c.post(`/finance/operations/${id}/cancel`, REASON),
        await c.post('/finance/periods/close', { through: day(-1) }),
        await c.post('/finance/periods/reopen', REASON),
        await c.post(`/supplies/${id}/offset-prepayment`),
      ];
      expect(replies.map((r) => r.body.code)).toEqual(replies.map(() => 'PERMISSION_DENIED'));
    });

    it('счёт другой клиники не принимается', async () => {
      const other = await clinic.db.insertInto('clinic').values({ name: 'Другая', legal_name: 'ООО Другая', inn: '7700000001', address: 'Москва' }).returning('id').executeTakeFirstOrThrow();
      await sql`SELECT open_books(${other.id})`.execute(clinic.db);
      const { id } = await clinic.db.selectFrom('fin_account').select('id').where('clinic_id', '=', other.id).where('kind', '=', 'bank').executeTakeFirstOrThrow();
      expect(await send({ kind: 'income', category: 'Взнос собственника', accountId: id })).toMatchObject({ status: 404 });
    });
  });

  describe('поступления от пациентов (ФИН-02)', () => {
    it('оплата, аванс и возврат сами попадают на счета; зачёт аванса деньги не удваивает', async () => {
      const [till, transit] = [await balance('till'), await balance('transit')];
      const patientId = await desk.patient();
      const visit = await desk.closedVisit(patientId);
      await desk.advance(patientId, 100_000);
      const r = await desk.pay(visit, [{ kind: 'advance', amountKop: 100_000 }, { kind: 'cash', amountKop: 250_000 }, { kind: 'card', amountKop: 500_000 }, { kind: 'sbp', amountKop: 100_000 }]);
      expect(r.status).toBe(201);
      expect(await balance('till')).toBe(till + 350_000);
      expect(await balance('transit')).toBe(transit + 600_000);

      const rows = (await view()).operations.filter((o) => o.auto);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ date: day(0), kind: 'income', category: 'Оплаты пациентов', number: 'Касса' });
      expect(await cancel(rows[0]!.id)).toMatchObject({ body: { code: 'AUTO_OPERATION' } });

      const [paid] = (await desk.refundable(patientId)).filter((p: { kind: string }) => p.kind === 'payment');
      const line = paid.lines[0];
      expect((await desk.refund({ paymentId: paid.paymentId, expectedLeftKop: paid.leftKop, lines: [{ renderedServiceId: line.renderedServiceId, amountKop: line.leftKop }] })).status).toBe(201);
      const after = (await balance('till')) + (await balance('transit'));
      // Часть возврата ушла на аванс, остальное — деньгами. Сумма по счетам равна сумме в кассе.
      const { rows: cash } = await sql<{ kop: number }>`
        SELECT sum(CASE p.kind WHEN 'refund' THEN -t.amount_kop ELSE t.amount_kop END)::bigint AS kop FROM payment p JOIN payment_tender t ON t.payment_id = p.id WHERE t.method <> 'advance'`.execute(clinic.db);
      expect(after).toBe(cash[0]!.kop);
    });
  });

  describe('счёт у каждой кассы (решение 29.12)', () => {
    const tills = async () => (await view()).accounts.filter((a) => a.kind === 'till');
    const till = async (name: string) => (await tills()).find((a) => a.name === name);

    it('наличные попадают на счёт кассы, в смене которой их приняли; возврат уменьшает кассу, где его провели', async () => {
      const roomId = await desk.room('Кабинет Ф');
      await desk.register(roomId);
      const first = (await till('Касса: Кабинет Т'))!.balanceKop;
      const transit = await balance('transit');
      expect(await till('Касса: Кабинет Ф')).toMatchObject({ balanceKop: 0 });
      const patientId = await desk.patient();
      const visit = await desk.closedVisit(patientId, undefined, roomId);
      expect((await desk.admin.put('/cash-shifts/register', { roomId })).status).toBe(204);
      expect((await desk.admin.post('/cash-shifts/open')).status).toBe(204);
      expect((await desk.pay(visit, [{ kind: 'cash', amountKop: 450_000 }, { kind: 'card', amountKop: 500_000 }])).status).toBe(201);
      expect([(await till('Касса: Кабинет Т'))!.balanceKop, (await till('Касса: Кабинет Ф'))!.balanceKop, await balance('transit')]).toEqual([first, 450_000, transit + 500_000]);
      expect(new Set((await view()).operations.map((o) => o.id)).size).toBe((await view()).operations.length);
      // Деньги одной кассы не покрывают расход другой.
      const second = (await till('Касса: Кабинет Ф'))!.id;
      expect(await send({ accountId: second, amountKop: 450_001 })).toMatchObject({ body: { code: 'INSUFFICIENT_FUNDS', detail: expect.stringContaining('Касса: Кабинет Ф') } });

      const [paid] = (await desk.refundable(patientId)).filter((p: { kind: string }) => p.kind === 'payment');
      await desk.manager.put('/cash-shifts/register', { roomId: desk.roomId });
      const line = paid.lines[0];
      expect((await desk.refund({ paymentId: paid.paymentId, expectedLeftKop: paid.leftKop, lines: [{ renderedServiceId: line.renderedServiceId, amountKop: 10_000 }] })).status).toBe(201);
      const after = [(await till('Касса: Кабинет Т'))!.balanceKop, (await till('Касса: Кабинет Ф'))!.balanceKop, await balance('transit')];
      expect(after[1]).toBe(450_000);
      expect(after[0]! + after[2]!).toBe(first + transit + 500_000 - 10_000);
      await desk.admin.put('/cash-shifts/register', { roomId: desk.roomId });
    });

    it('отключённая касса без операций не показывается, с операциями остаётся; имя берётся из кабинета', async () => {
      const roomId = await desk.room('Кабинет Х');
      await desk.register(roomId);
      expect(await till('Касса: Кабинет Х')).toBeDefined();
      await clinic.db.updateTable('cash_register').set({ is_active: false }).where('room_id', '=', roomId).execute();
      expect((await tills()).map((a) => a.name).join()).not.toContain('Кабинет Х');
      await clinic.db.updateTable('room').set({ name: 'Хирургия' }).where('id', '=', roomId).execute();
      const { id } = await clinic.db.selectFrom('fin_account as a').innerJoin('cash_register as c', 'c.id', 'a.register_id').select('a.id').where('c.room_id', '=', roomId).executeTakeFirstOrThrow();
      const op = await income({ accountId: id });
      expect(await till('Касса: Хирургия (отключена)')).toMatchObject({ balanceKop: 10_000_000 });
      await cancel(op.id);
    });
  });

  describe('операции (ФИН-03…05)', () => {
    it('двойное нажатие проводит операцию один раз; тот же ключ с другой суммой — ошибка', async () => {
      await income();
      const before = await balance('bank');
      const key = randomUUID();
      expect((await Promise.all([send({}, key), send({}, key), send({}, key)])).map((r) => r.status)).toEqual([204, 204, 204]);
      expect(await balance('bank')).toBe(before - 10_000);
      expect(await send({ amountKop: 20_000 }, key)).toMatchObject({ body: { code: 'IDEMPOTENCY_MISMATCH' } });
      expect(await manager.post('/finance/operations', { kind: 'expense' })).toMatchObject({ status: 422 });
    });

    it('статья, комментарий к «Прочему», сумма и дата обязательны', async () => {
      const bad = [{ category: 'Выдумка' }, { category: 'Взнос собственника' }, { category: 'Прочее' }, { amountKop: 0 }, { amountKop: 10.5 }, { date: day(1) }, { date: day(-90) }, { date: '2027-02-30' }, { supplyId: randomUUID() }];
      for (const p of bad) expect(await send(p), JSON.stringify(p)).toMatchObject({ status: 422, body: { code: 'VALIDATION' } });
    });

    it('счёт не уходит в минус, в том числе задним числом', async () => {
      await income({ accountId: account.cash, date: day(-2), amountKop: 50_000 });
      const safe = { accountId: account.cash };
      expect(await send({ ...safe, amountKop: 50_001 })).toMatchObject({ body: { code: 'INSUFFICIENT_FUNDS' } });
      expect(await send({ ...safe, date: day(-3) })).toMatchObject({ body: { code: 'INSUFFICIENT_FUNDS' } });
      const spent = await make({ ...safe, amountKop: 50_000 });
      // Поступление нельзя отменить, если деньги уже потрачены.
      const source = (await view()).operations.find((o) => o.accountId === account.cash && o.kind === 'income')!;
      expect(await cancel(source.id)).toMatchObject({ body: { code: 'INSUFFICIENT_FUNDS' } });
      await cancel(spent.id);
      expect((await cancel(source.id)).status).toBe(204);
      expect(await balance('cash')).toBe(0);
      expect(await cancel(source.id)).toMatchObject({ body: { code: 'INVALID_STATUS' } });
    });

    it('последние деньги не потратить дважды одновременно', async () => {
      const source = await income({ accountId: account.cash, amountKop: 10_000 });
      const both = await Promise.all([send({ accountId: account.cash }), send({ accountId: account.cash })]);
      expect(both.map((r) => r.status).sort()).toEqual([204, 409]);
      expect(await balance('cash')).toBe(0);
      const spent = (await view()).operations.find((o) => o.accountId === account.cash && o.kind === 'expense' && !o.cancelled)!;
      await cancel(spent.id);
      await cancel(source.id);
    });

    it('минус из-за возврата пациенту не мешает внести деньги, но тратить не даёт', async () => {
      const patientId = await desk.patient();
      await desk.advance(patientId, 30_000);
      const all = await balance('till');
      const taken = await make({ kind: 'transfer', category: undefined, accountId: account.till, toAccountId: account.cash, amountKop: all });
      const [advance] = await desk.refundable(patientId);
      await desk.refund({ paymentId: advance.paymentId, expectedLeftKop: 30_000, lines: [{ amountKop: 30_000 }] });
      expect(await balance('till')).toBe(-30_000);
      expect(await send({ accountId: account.till, amountKop: 1 })).toMatchObject({ body: { code: 'INSUFFICIENT_FUNDS' } });
      const back = { kind: 'transfer', category: undefined, accountId: account.cash, toAccountId: account.till };
      expect((await send({ ...back, amountKop: 10_000 })).status).toBe(204);
      expect((await send({ ...back, amountKop: 20_000 })).status).toBe(204);
      expect(await balance('till')).toBe(0);
      expect((await cancel(taken.id)).body.code).toBe('INSUFFICIENT_FUNDS');
    });

    it('перемещение с комиссией: комиссия в списаниях и отменяется вместе с ним', async () => {
      await income();
      const [bank, cash] = [await balance('bank'), await balance('cash')];
      const op = await make({ kind: 'transfer', category: undefined, toAccountId: account.cash, amountKop: 980_000, feeKop: 20_000 });
      expect([await balance('bank'), await balance('cash')]).toEqual([bank - 1_000_000, cash + 980_000]);
      const fee = (await view()).operations.find((o) => o.transferId === op.id)!;
      expect(fee).toMatchObject({ kind: 'expense', category: 'Комиссия банка', amountKop: 20_000, comment: `К перемещению ${op.number}` });
      expect(await cancel(fee.id)).toMatchObject({ status: 422 });
      expect((await cancel(op.id, 'не та сумма')).status).toBe(204);
      expect([await balance('bank'), await balance('cash')]).toEqual([bank, cash]);
      expect((await view()).operations.find((o) => o.id === fee.id)!.cancelled).toMatchObject({ reason: 'не та сумма', by: 'Громова Т.' });
      expect(await send({ kind: 'transfer', category: undefined, toAccountId: account.bank })).toMatchObject({ status: 422 });
    });
  });

  describe('поставки (ФИН-03, ФИН-07)', () => {
    const delivered = async (supplier: string) => store.supply([{ materialId: await store.material(), packs: 3 }], { supplier });
    const payable = async (id: string) => (await view()).payables.find((p) => p.supplyId === id)!;
    const pay = (supplyId: string, amountKop: number, p: object = {}) => send({ category: 'Материалы', supplyId, amountKop, ...p });

    it('до сверки цен не оплатить, больше остатка не заплатить, после оплаты цены не изменить', async () => {
      await income({ date: day(-1) });
      const id = await delivered('МедРасходник');
      expect(await pay(id, 1)).toMatchObject({ body: { code: 'PRICES_NOT_CHECKED' } });
      await store.checkPrices(id, 100_000);
      expect(await pay(id, 300_001)).toMatchObject({ body: { code: 'OVERPAY' } });
      expect(await pay(id, 1000, { date: day(-1) })).toMatchObject({ status: 422 });
      expect(await pay(id, 1000, { category: 'Реклама' })).toMatchObject({ status: 422 });
      const both = await Promise.all([pay(id, 200_000), pay(id, 200_000)]);
      expect(both.map((r) => r.status).sort()).toEqual([204, 409]);
      expect(await payable(id)).toMatchObject({ totalKop: 300_000, dueKop: 100_000, checked: true });
      expect((await pay(id, 100_000)).status).toBe(204);
      expect(await pay(id, 1)).toMatchObject({ body: { code: 'ALREADY_PAID' } });
      expect(await manager.post(`/supplies/${id}/check-prices`, { prices: [] })).toMatchObject({ body: { code: 'ALREADY_PAID' } });
      expect(await manager.post(`/supplies/${id}/cancel`, REASON)).toMatchObject({ body: { code: 'ALREADY_PAID' } });
    });

    it('предоплата зачитывается в поставку без второго списания; правка цен и отмена снимают зачёт', async () => {
      await income();
      expect(await send({ category: 'Материалы' })).toMatchObject({ status: 422 });
      // Поставщика ещё нет в списке: предоплата заводит его сама.
      const first = await make({ category: 'Материалы', counterparty: 'Новый поставщик', amountKop: 50_000 });
      await make({ category: 'Материалы', counterparty: 'новый поставщик', amountKop: 200_000 });
      const left = async () => (await view()).prepayments.find((p) => p.supplier === 'Новый поставщик')?.leftKop ?? 0;
      expect(await left()).toBe(250_000);

      const id = await delivered('Новый поставщик');
      const offset = () => manager.post(`/supplies/${id}/offset-prepayment`);
      expect(await offset()).toMatchObject({ body: { code: 'PRICES_NOT_CHECKED' } });
      await store.checkPrices(id, 30_000);
      const bank = await balance('bank');
      const both = await Promise.all([offset(), offset()]);
      expect(both.map((r) => r.status).sort()).toEqual([204, 409]);
      expect(await payable(id)).toMatchObject({ dueKop: 0, offsetKop: 90_000 });
      expect([await left(), await balance('bank')]).toEqual([160_000, bank]);

      await store.checkPrices(id, 100_000);
      expect([await payable(id), await left()]).toMatchObject([{ dueKop: 300_000, offsetKop: 0 }, 250_000]);
      await offset();
      expect([await payable(id), await left()]).toMatchObject([{ dueKop: 50_000, offsetKop: 250_000 }, 0]);
      await cancel(first.id, 'поставщик вернул деньги');
      expect(await payable(id)).toMatchObject({ dueKop: 100_000, offsetKop: 200_000 });
      expect((await manager.post(`/supplies/${id}/cancel`, REASON)).status).toBe(204);
      expect([await payable(id), await left()]).toEqual([undefined, 200_000]);
    });
  });

  describe('закрытие периода (ФИН-06)', () => {
    it('в закрытом периоде нельзя добавить и отменить; открыть можно с причиной, она в журнале', async () => {
      const past = await income({ date: day(-5) });
      const close = (through: string) => manager.post('/finance/periods/close', { through });
      expect(await manager.post('/finance/periods/reopen', REASON)).toMatchObject({ body: { code: 'INVALID_STATUS' } });
      for (const through of [day(0), day(-90)]) expect(await close(through)).toMatchObject({ status: 422 });
      expect((await close(day(-3))).status).toBe(204);
      expect(await close(day(-3))).toMatchObject({ status: 422 });
      expect((await view()).closedThrough).toBe(day(-3));
      expect(await send({ date: day(-3) })).toMatchObject({ body: { code: 'PERIOD_CLOSED' } });
      expect(await cancel(past.id)).toMatchObject({ body: { code: 'PERIOD_CLOSED' } });
      await expect(clinic.db.updateTable('fin_operation').set({ cancelled_at: new Date(), cancelled_by: store.manager.person.userId, cancel_reason: 'в обход' }).where('id', '=', past.id).execute()).rejects.toMatchObject({ code: '23514' });
      expect((await send({ date: day(-2) })).status).toBe(204);
      expect(await manager.post('/finance/periods/reopen', { reason: ' ' })).toMatchObject({ status: 422 });
      expect((await manager.post('/finance/periods/reopen', { reason: 'нашли чек' })).status).toBe(204);
      expect((await view()).closedThrough).toBeUndefined();
      const log = await clinic.db.selectFrom('audit_log').select('summary').where('entity', '=', 'books').orderBy('id', 'desc').executeTakeFirstOrThrow();
      expect(log.summary).toContain('нашли чек');
    });
  });

  it('проведённую операцию нельзя изменить и удалить в обход сервера', async () => {
    await expect(clinic.db.updateTable('fin_operation').set({ amount_kop: 1 }).where('cancelled_at', 'is', null).execute()).rejects.toMatchObject({ code: '23514' });
    await expect(clinic.db.deleteFrom('fin_operation').execute()).rejects.toThrow(/forbidden/);
    await expect(clinic.db.deleteFrom('prepayment_offset').execute()).rejects.toThrow(/forbidden/);
  });
});
