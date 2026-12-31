import { beforeEach, expect, it, vi } from 'vitest';
import type { KioskApi, KioskPayInput } from '../../domain/kiosk';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import type { MiniMisApi } from '../contract';

let m: typeof import('./mockApi');
let api: MiniMisApi;
let kiosk: KioskApi;
const as = (role: RoleCode) => m.setMockViewer({ name: role, permissions: ROLE_PERMISSIONS[role] });
/** Приём сегодня на 5 500 ₽ и долг 14 000 ₽. */
const BOTH = ['+7 900 000-00-01', '1992-05-14'] as const;
/** Только долг 1 200 ₽ с января. */
const DEBT = ['+7 900 000-77-02', '1985-07-04'] as const;
const input = (over: Partial<KioskPayInput> = {}): KioskPayInput => ({ method: 'card', withDebt: true, expectedKop: 1_950_000, receipt: { by: 'print' }, ...over });
const queued = async (patientId: string) => (await api.toPay()).find((q) => q.patientId === patientId);

beforeEach(async () => {
  vi.resetModules();
  m = await import('./mockApi');
  api = m.mockApi;
  kiosk = m.mockKioskApi;
  m.setKioskDemo({ waitMs: 0 });
  as('admin');
});

it('в счёте только суммы, без имени и услуг', async () => {
  expect(await kiosk.payIdentify(...BOTH)).toEqual({ state: 'bill', bill: { visitKop: 550_000, discountKop: 0, discountPending: false, advanceKop: 0, debtKop: 1_400_000, online: true } });
});

it('оплата картой закрывает приём и долг, а в смену сотрудника не попадает', async () => {
  const before = await api.cashShiftTotals();
  await kiosk.payIdentify(...BOTH);
  expect(await kiosk.pay(input())).toEqual({ result: 'paid', receipt: 'done' });
  expect(await queued('p-smirnova')).toBeUndefined();
  expect((await api.patientSummary('p-smirnova')).debtKop).toBe(0);
  expect(await api.cashShiftTotals()).toEqual(before);
  expect(await m.mockKioskCashbox.state()).toMatchObject({ card: 1_950_000, receipts: 1 });
  as('manager');
  expect((await api.cashDay('2027-02-08')).shifts.find((s) => s.registerId === 'kiosk')).toMatchObject({ received: { cash: 0, card: 1_950_000, sbp: 0 } });
  as('admin');
  expect(await kiosk.payIdentify(...BOTH)).toEqual({ state: 'none' });
});

it('можно оплатить только сегодняшний приём, долг останется', async () => {
  await kiosk.payIdentify(...BOTH);
  await kiosk.pay(input({ withDebt: false, expectedKop: 550_000 }));
  expect((await api.patientSummary('p-smirnova')).debtKop).toBe(1_400_000);
  // Приём оплачен, но долг можно заплатить отдельно, как и у пациента без визита сегодня.
  expect(await kiosk.payIdentify(...BOTH)).toMatchObject({ bill: { visitKop: 0, debtKop: 1_400_000 } });
  await kiosk.payIdentify(...DEBT);
  expect(await kiosk.pay(input({ expectedKop: 120_000 }))).toMatchObject({ result: 'paid' });
  expect((await api.patientSummary('p-kovalev')).debtKop).toBe(0);
});

it('сумма изменилась или касса киоска молчит: деньги не списываем', async () => {
  await kiosk.payIdentify(...BOTH);
  await expect(kiosk.pay(input({ expectedKop: 1 }))).rejects.toMatchObject({ code: 'DUE_CHANGED' });
  m.setKioskDemo({ bank: 'no_register' });
  await expect(kiosk.pay(input())).rejects.toMatchObject({ code: 'KKT_OFFLINE' });
  expect((await queued('p-smirnova'))?.visitDueKop).toBe(550_000);
});

it('отказ банка и отмена оставляют счёт как был', async () => {
  await kiosk.payIdentify(...BOTH);
  m.setKioskDemo({ bank: 'declined' });
  expect(await kiosk.pay(input())).toEqual({ result: 'declined' });
  m.setKioskDemo({ bank: 'ok', waitMs: 10_000 });
  const going = kiosk.pay(input());
  const { id } = { id: (await queued('p-smirnova'))!.appointmentId };
  // Пока ждём банк, ассистент не примет наличные за тот же приём и не переведёт его в долг.
  await expect(api.pay({ appointmentId: id, tenders: [{ kind: 'cash', amountKop: 1_950_000 }], expectedDueKop: 1_950_000, idempotencyKey: 'x' })).rejects.toMatchObject({ code: 'KIOSK_PAYING' });
  await expect(api.creditVisit(id)).rejects.toMatchObject({ code: 'KIOSK_PAYING' });
  await kiosk.payCancel();
  expect(await going).toEqual({ result: 'cancelled' });
  expect((await queued('p-smirnova'))?.kiosk).toBeUndefined();
});

it.each([true, false])('банк не ответил: второй раз не платим, пока сотрудник не проверит (деньги пришли: %s)', async (paid) => {
  m.setKioskDemo({ bank: 'lost' });
  await kiosk.payIdentify(...BOTH);
  expect(await kiosk.pay(input({ withDebt: false, expectedKop: 550_000 }))).toEqual({ result: 'unknown' });
  expect(await kiosk.payIdentify(...BOTH)).toEqual({ state: 'checking' });
  const [doubt] = (await m.mockKioskCashbox.state()).doubts;
  expect(doubt).toMatchObject({ amountKop: 550_000 });
  await m.mockKioskCashbox.resolve({ id: doubt.id, paid });
  m.setKioskDemo({ bank: 'ok' });
  expect(await kiosk.payIdentify(...BOTH)).toMatchObject({ bill: { visitKop: paid ? 0 : 550_000, debtKop: 1_400_000 } });
  expect(await kiosk.pay(input({ expectedKop: paid ? 1_400_000 : 1_950_000 }))).toMatchObject({ result: 'paid' });
});

it('деньги пришли, чек не пробит: оплата учтена, чек в списке кассы', async () => {
  m.setKioskDemo({ bank: 'no_receipt' });
  await kiosk.payIdentify(...DEBT);
  expect(await kiosk.pay(input({ expectedKop: 120_000 }))).toEqual({ result: 'paid', receipt: 'later' });
  expect((await api.patientSummary('p-kovalev')).debtKop).toBe(0);
  expect((await api.fiscalProblems()).map((p) => p.amountKop)).toContain(120_000);
});

it('наличные: сотрудник с кассой видит пометку и принимает оплату, возврат ему закрыт', async () => {
  for (const who of [BOTH, DEBT] as const) {
    await kiosk.payIdentify(who[0], who[1]);
    await kiosk.payCash();
  }
  expect(await queued('p-kovalev')).toMatchObject({ kiosk: 'cash', visitDueKop: 0, debtKop: 120_000 });
  const q = (await queued('p-smirnova'))!;
  expect(q.kiosk).toBe('cash');
  // Долг не смешивается с визитом: после оплаты визита пациент остаётся в очереди только с долгом.
  await api.pay({ appointmentId: q.appointmentId, tenders: [{ kind: 'cash', amountKop: 550_000 }], expectedDueKop: 550_000, idempotencyKey: 'y' });
  expect(await queued('p-smirnova')).toMatchObject({ kiosk: 'cash', visitDueKop: 0, debtKop: 1_400_000 });
  await api.payDebt({ patientId: 'p-smirnova', tenders: [{ kind: 'cash', amountKop: 1_400_000 }], expectedDebtKop: 1_400_000, idempotencyKey: 'z' });
  expect(await queued('p-smirnova')).toBeUndefined();
  await expect(api.refundable('p-smirnova')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
});

it('согласованная скидка и аванс уже учтены в сумме', async () => {
  const { appointmentId } = (await queued('p-smirnova'))!;
  const { requestId } = await api.requestDiscount(appointmentId, 10, 'Повторное лечение');
  expect(await kiosk.payIdentify(...BOTH)).toMatchObject({ bill: { discountKop: 0, discountPending: true } });
  as('manager');
  await api.decideDiscount(requestId, true);
  await api.payAdvance({ patientId: 'p-smirnova', tenders: [{ kind: 'cash', amountKop: 600_000 }], expectedAdvanceKop: 0, idempotencyKey: 'a' });
  // Аванс закрывает приём целиком, на долг он не идёт.
  expect(await kiosk.payIdentify(...BOTH)).toMatchObject({ bill: { discountKop: 55_000, discountPending: false, advanceKop: 495_000 } });
  expect(await kiosk.pay(input({ method: 'advance', withDebt: false, expectedKop: 0 }))).toMatchObject({ result: 'paid' });
  expect(await api.patientSummary('p-smirnova')).toMatchObject({ advanceKop: 105_000, debtKop: 1_400_000 });
});
