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
    as('admin');
    const before = await api.cashShiftTotals();
    const q = (await api.toPay()).find((x) => x.roomId === 'r2')!;
    const input = { appointmentId: q.appointmentId, tenders: cash(q.visitDueKop), expectedDueKop: q.visitDueKop + q.debtKop, idempotencyKey: next() };
    await api.selectRegister('r2');
    await expect(api.pay(input)).rejects.toMatchObject({ code: 'CASH_SHIFT_CLOSED' });
    await api.openCashShift();
    const { number } = (await api.clinicStatus()).cashShift!;
    await expect(api.closeCashShift(number)).rejects.toMatchObject({ code: 'TO_PAY_NOT_EMPTY' });
    await api.pay({ ...input, idempotencyKey: next() });
    expect((await api.cashShiftTotals()).received.cash).toBe(q.visitDueKop);
    // В первом кабинете ещё есть неоплаченный приём, но второй кассе он закрыться не мешает.
    expect((await api.toPay()).length).toBeGreaterThan(0);
    await api.closeCashShift(number);
    await api.selectRegister('r1');
    expect(await api.cashShiftTotals()).toEqual(before);
    expect((await api.clinicStatus()).registers).toMatchObject([{ open: true, current: true }, { open: false, current: false }]);
  });
});

describe('Оплата в приёме (решение 30.12)', () => {
  const card = (amountKop: number) => [{ kind: 'card' as const, amountKop }];
  /** Соколов: план № 13 подписан, приём начат, ИДС есть. */
  const visit = async () => {
    const m = await import('./mockApi');
    m.setMockViewer({ name: 'Орлова Т. А.', permissions: ROLE_PERMISSIONS.doctor, doctorId: 'd-orlova' });
    const a = (await api.day('2027-02-08')).appointments.find((x) => x.patientId === 'p-sokolov')!;
    await api.startVisit(a.id, { kind: 'plan', planId: 'plan-13' });
    const { encounter, plan } = await api.encounter(a.id);
    const summary = await api.patientSummary('p-sokolov');
    const items = plan!.items.filter((i) => i.state === 'planned' && summary.patient.documents.some((d) => d.kind === `ids_${i.idsKind}` && d.signedAt));
    const services = items.map((i) => ({ serviceId: i.serviceId, name: i.name, tooth: i.tooth, qty: 1, priceKop: i.priceKop, source: 'plan' as const, sourceNote: '', planItemId: i.id }));
    return { id: a.id, services, encounter: { ...encounter, diagnoses: [{ code: 'K04.0', name: 'Пульпит' }], treatment: 'Лечение' } };
  };
  const billed = async (id: string) => (await api.paymentContext(id)).lines.reduce((n, l) => n + l.dueKop, 0);

  it('до оплаты услуги можно менять, после оплаты они заблокированы, а приём закрывается', async () => {
    const { id, services, encounter } = await visit();
    expect(services.length).toBeGreaterThan(0);
    await api.billEncounter({ appointmentId: id, services });
    await api.billEncounter({ appointmentId: id, services: services.slice(0, 1) });
    const due = await billed(id);
    expect(due).toBe(services[0]!.priceKop);
    await expect(api.creditVisit(id)).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    await api.pay({ appointmentId: id, tenders: card(due), expectedDueKop: due, idempotencyKey: next() });

    const after = await api.encounter(id);
    expect(after.appointment).toMatchObject({ status: 'in_chair', servicesPaidAt: expect.any(String) });
    expect(after.plan!.items.find((i) => i.id === services[0]!.planItemId)!.state).toBe('done');
    await expect(api.billEncounter({ appointmentId: id, services })).rejects.toMatchObject({ code: 'SERVICES_PAID' });

    // Другой набор услуг при закрытии на оплаченное не влияет.
    await api.closeEncounter({ appointmentId: id, encounter, services });
    const closed = await api.encounter(id);
    expect(closed.appointment.status).toBe('completed');
    expect(closed.services).toHaveLength(1);
    expect((await api.toPay()).map((q) => q.appointmentId)).not.toContain(id);
  });

  it('счёт выставлен, но не оплачен: приём закрывается без двойных услуг и встаёт в очередь', async () => {
    const { id, services, encounter } = await visit();
    await api.billEncounter({ appointmentId: id, services });
    await api.closeEncounter({ appointmentId: id, encounter, services });
    expect((await api.encounter(id)).services).toHaveLength(services.length);
    expect((await api.toPay()).map((q) => q.appointmentId)).toContain(id);
  });

  it('визит оплачивают целиком, старый долг отдельно и частями', async () => {
    const q = (await api.toPay()).find((x) => x.debtKop > 0)!;
    const pay = (amountKop: number) => api.pay({ appointmentId: q.appointmentId, tenders: card(amountKop), expectedDueKop: q.visitDueKop, idempotencyKey: next() });
    await expect(pay(q.visitDueKop - 100)).rejects.toMatchObject({ code: 'UNDERPAY' });
    await expect(pay(q.visitDueKop + 100)).rejects.toMatchObject({ code: 'OVERPAY' });
    await pay(q.visitDueKop);
    expect((await money(q.patientId)).debtKop).toBe(q.debtKop);
    const debt = (amountKop: number, expectedDebtKop: number) => api.payDebt({ patientId: q.patientId, tenders: cash(amountKop), expectedDebtKop, idempotencyKey: next() });
    const [r] = await debt(100_000, q.debtKop);
    expect(r!.lines[0]!.attribute).toBe('Оплата кредита');
    expect((await money(q.patientId)).debtKop).toBe(q.debtKop - 100_000);
    await expect(debt(100_000, q.debtKop)).rejects.toMatchObject({ code: 'DUE_CHANGED' });
  });

  it('списание с аванса: остаток доплачивают, больше аванса не списать', async () => {
    const { id, patientId, ctx, visitDue } = await waiting();
    await api.payAdvance({ patientId, tenders: cash(100_000), expectedAdvanceKop: ctx.advanceKop, idempotencyKey: next() });
    const advanceKop = ctx.advanceKop + 100_000;
    const pay = (advance: number) => api.pay({ appointmentId: id, tenders: [{ kind: 'advance', amountKop: advance }, ...card(visitDue - advance)], expectedDueKop: visitDue, idempotencyKey: next() });
    await expect(pay(advanceKop + 100)).rejects.toMatchObject({ code: 'DUE_CHANGED' });
    const [r] = await pay(advanceKop);
    expect(r).toMatchObject({ advanceKop, tenders: [{ method: 'card', amountKop: visitDue - advanceKop }] });
    expect((await money(patientId)).advanceKop).toBe(0);
  });
});

describe('Смены за день (решение 30.12)', () => {
  it('видны все три кассы, суммы дня равны поступлениям в «Финансах»', async () => {
    as('manager');
    const day = await api.cashDay('2027-02-05');
    expect(day.registers.map((r) => r.name)).toEqual(['Кабинет 1', 'Кабинет 2', 'Терминал самообслуживания']);
    const total = day.shifts.reduce((n, x) => n + x.received.cash + x.received.card + x.received.sbp - x.refunded.cash - x.refunded.card - x.refunded.sbp, 0);
    const fin = (await api.finance()).operations.filter((o) => o.auto && o.date === '2027-02-05').reduce((n, o) => n + o.amountKop, 0);
    expect(total).toBe(fin);
    expect(day.shifts.find((x) => x.registerId === 'kiosk')?.received.cash ?? 0).toBe(0);
  });

  it('прошлые смены видит только управляющая', async () => {
    for (const role of ['admin', 'doctor'] as const) {
      as(role);
      await expect(api.cashDay('2027-02-05')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    }
  });
});
