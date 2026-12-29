import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import type { MiniMisApi } from '../contract';

let api: MiniMisApi;
let as: (role: RoleCode) => void;
let setOnline: (online: boolean) => void;
let key = 0;
const next = () => `key-${++key}`;

beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  setOnline = m.setMockFiscalOnline;
  as = (role) => m.setMockViewer({ name: role, permissions: ROLE_PERMISSIONS[role] });
  as('admin');
});

const waiting = async () => {
  const [q] = await api.toPay();
  const ctx = await api.paymentContext(q.appointmentId);
  return { id: q.appointmentId, patientId: q.patientId, ctx, due: ctx.lines.reduce((n, l) => n + l.dueKop, 0), visitDue: q.visitDueKop };
};
const cash = (amountKop: number) => [{ kind: 'cash' as const, amountKop }];
const money = async (patientId: string) => {
  const { debtKop, advanceKop } = await api.patientSummary(patientId);
  return { debtKop, advanceKop };
};

/** Правила те же, что в backend/test/api/payments.test.ts. */
describe('Касса в демо (КСС)', () => {
  it('новый ключ после потерянного ответа не проводит оплату второй раз', async () => {
    const { id, due } = await waiting();
    await api.pay({ appointmentId: id, tenders: cash(due), expectedDueKop: due, idempotencyKey: next() });
    await expect(api.pay({ appointmentId: id, tenders: cash(due), expectedDueKop: due, idempotencyKey: next() })).rejects.toMatchObject({ code: 'DUE_CHANGED' });
  });

  it('аванс: повтор с тем же ключом один раз, с новым остановлен', async () => {
    const { patientId } = await waiting();
    const { advanceKop } = await money(patientId);
    const input = { patientId, tenders: cash(100_000), expectedAdvanceKop: advanceKop, idempotencyKey: next() };
    const [first] = await api.payAdvance(input);
    expect((await api.payAdvance(input))[0].id).toBe(first.id);
    await expect(api.payAdvance({ ...input, idempotencyKey: next() })).rejects.toMatchObject({ code: 'DUE_CHANGED' });
    expect((await money(patientId)).advanceKop).toBe(advanceKop + 100_000);
  });

  it('возврат: только управляющая, долг не появляется, больше принятого не вернуть', async () => {
    const { id, patientId, due } = await waiting();
    await api.pay({ appointmentId: id, tenders: cash(due), expectedDueKop: due, idempotencyKey: next() });
    await expect(api.refundable(patientId)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    as('manager');
    const before = await money(patientId);
    const [p] = await api.refundable(patientId);
    const [line] = p.lines;
    const back = { paymentId: p.paymentId, reason: 'Не подошло', expectedLeftKop: p.leftKop };
    await expect(api.refund({ ...back, lines: [{ ...line, amountKop: line.leftKop + 1 }], idempotencyKey: next() })).rejects.toMatchObject({ code: 'OVER_REFUND' });
    const [r] = await api.refund({ ...back, lines: [{ renderedServiceId: line.renderedServiceId, amountKop: 50_000 }], idempotencyKey: next() });
    expect(r).toMatchObject({ refund: true, tenders: [{ method: 'cash', amountKop: 50_000 }] });
    expect(await money(patientId)).toEqual(before);
    expect((await api.cashShiftTotals()).refunded.cash).toBe(50_000);
  });

  it('разовая скидка действует после согласия управляющей и только на этот визит', async () => {
    const { id, due, visitDue } = await waiting();
    const { requestId } = await api.requestDiscount(id, 10, 'Долго ждал');
    const pay = () => api.pay({ appointmentId: id, discountId: requestId, tenders: cash(due - visitDue * 0.1), expectedDueKop: due, idempotencyKey: next() });
    await expect(pay()).rejects.toMatchObject({ code: 'DISCOUNT_NOT_ALLOWED' });
    await expect(api.decideDiscount(requestId, true)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    as('manager');
    expect(await api.discountRequests()).toHaveLength(1);
    await api.decideDiscount(requestId, true);
    as('admin');
    await pay();
    expect((await api.toPay()).map((q) => q.appointmentId)).not.toContain(id);
  });

  it('смена закрывается при пустой очереди; без смены деньги не принять', async () => {
    const { number } = (await api.clinicStatus()).cashShift!;
    await expect(api.closeCashShift(number)).rejects.toMatchObject({ code: 'TO_PAY_NOT_EMPTY' });
    const { patientId } = await waiting();
    for (const q of await api.toPay()) await api.creditVisit(q.appointmentId);
    await api.closeCashShift(number);
    await expect(api.payAdvance({ patientId, tenders: cash(100), expectedAdvanceKop: 0, idempotencyKey: next() })).rejects.toMatchObject({ code: 'CASH_SHIFT_CLOSED' });
    await api.openCashShift();
    expect((await api.cashShiftTotals()).received).toEqual({ cash: 0, card: 0, sbp: 0 });
  });

  it('касса не на связи: деньги учтены, чек пробивается позже один раз', async () => {
    const was = (await api.fiscalProblems()).length;
    setOnline(false);
    const { id, due } = await waiting();
    const [r] = await api.pay({ appointmentId: id, tenders: cash(due), expectedDueKop: due, idempotencyKey: next() });
    expect(r.status).toBe('needs_correction');
    await expect(api.correctReceipt(r.id)).rejects.toMatchObject({ code: 'KKT_OFFLINE' });
    setOnline(true);
    await api.correctReceipt(r.id);
    await expect(api.correctReceipt(r.id)).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    expect(await api.fiscalProblems()).toHaveLength(was);
  });

  it('кассы в кабинетах: свои смены, деньги и очередь перед закрытием', async () => {
    const { selectMockRegister } = await import('./mockApi');
    as('assistant');
    const before = await api.cashShiftTotals();
    const q = (await api.toPay()).find((x) => x.roomId === 'r2')!;
    const input = { appointmentId: q.appointmentId, tenders: cash(q.visitDueKop), expectedDueKop: q.visitDueKop + q.debtKop, idempotencyKey: next() };
    await selectMockRegister('r2');
    await expect(api.pay(input)).rejects.toMatchObject({ code: 'CASH_SHIFT_CLOSED' });
    await api.openCashShift();
    const { number } = (await api.clinicStatus()).cashShift!;
    await expect(api.closeCashShift(number)).rejects.toMatchObject({ code: 'TO_PAY_NOT_EMPTY' });
    await api.pay({ ...input, idempotencyKey: next() });
    expect((await api.cashShiftTotals()).received.cash).toBe(q.visitDueKop);
    // В первом кабинете ещё есть неоплаченный приём, но второй кассе он закрыться не мешает.
    expect((await api.toPay()).length).toBeGreaterThan(0);
    await api.closeCashShift(number);
    await selectMockRegister('r1');
    expect(await api.cashShiftTotals()).toEqual(before);
    expect((await api.clinicStatus()).registers).toMatchObject([{ open: true, current: true }, { open: false, current: false }]);
  });
});
