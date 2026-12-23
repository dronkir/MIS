import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '../../domain/permissions';
import type { RoleCode } from '../../domain/types';
import type { MiniMisApi, NewFinOperation } from '../contract';

const TODAY = '2027-02-08';
let api: MiniMisApi;
let as: (role: RoleCode) => void;
let key = 0;

/** Каждый тест получает свежую «базу»: остатки одного теста не влияют на другой. */
beforeEach(async () => {
  vi.resetModules();
  const m = await import('./mockApi');
  api = m.mockApi;
  as = (role) => m.setMockViewer({ name: role, permissions: ROLE_PERMISSIONS[role] });
  as('manager');
});

const pay = (p: Partial<NewFinOperation>): NewFinOperation => ({ kind: 'expense', date: TODAY, accountId: 'acc-bank', amountKop: 10000, category: 'Реклама', idempotencyKey: `k${++key}`, ...p });
const balance = async (id: string) => (await api.finance()).accounts.find((a) => a.id === id)!.balanceKop;
const qty = async (materialId: string, warehouseId: string) =>
  (await api.materials()).batches.filter((b) => b.materialId === materialId && b.warehouseId === warehouseId).reduce((n, b) => n + b.qty, 0);

describe('Права на финансы и материалы (решение 23.12)', () => {
  it.each(['admin', 'doctor', 'assistant'] as const)('%s не видит и не меняет финансы', async (role) => {
    as(role);
    await expect(api.finance()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(api.createFinOperation(pay({}))).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it.each(['admin', 'doctor'] as const)('%s не видит материалы', async (role) => {
    as(role);
    await expect(api.materials()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('ассистент видит материалы, но ни одной закупочной цены', async () => {
    as('assistant');
    const v = await api.materials();
    expect(v.batches.length).toBeGreaterThan(0);
    expect(JSON.stringify(v)).not.toContain('packPriceKop');
  });

  it('в приёме ассистент по-прежнему ничего не меняет', () => {
    expect(ROLE_PERMISSIONS.assistant).not.toContain('plan.edit');
    expect(ROLE_PERMISSIONS.assistant).not.toContain('encounter.edit');
  });
});

describe('Финансы', () => {
  it('оплата пациента сама попадает в поступления: наличные в кассу, карта в путь', async () => {
    const till = await balance('acc-till');
    const transit = await balance('acc-transit');
    const [visit] = await api.toPay();
    const ctx = await api.paymentContext(visit.appointmentId);
    const due = ctx.lines.reduce((n, l) => n + l.dueKop, 0);
    await api.pay({ appointmentId: visit.appointmentId, discountPercent: 0, idempotencyKey: 'p', tenders: [{ kind: 'cash', amountKop: 100000 }, { kind: 'card', amountKop: due - 100000 }] });
    expect(await balance('acc-till')).toBe(till + 100000);
    expect(await balance('acc-transit')).toBe(transit + due - 100000);
  });

  it('оплаты пациентов нельзя отменить в финансах', async () => {
    const auto = (await api.finance()).operations.find((o) => o.auto)!;
    await expect(api.cancelFinOperation(auto.id, 'ошибка')).rejects.toMatchObject({ code: 'AUTO_OPERATION' });
  });

  it('повтор с тем же ключом не проводит операцию дважды', async () => {
    const before = await balance('acc-bank');
    const op = pay({});
    await api.createFinOperation(op);
    await api.createFinOperation(op);
    expect(await balance('acc-bank')).toBe(before - 10000);
  });

  it('счёт не уходит в минус, в том числе задним числом', async () => {
    await expect(api.createFinOperation(pay({ accountId: 'acc-safe', amountKop: 99_000_000 }))).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
    // Сейчас в сейфе деньги есть, но 01.02 их там ещё не было.
    await expect(api.createFinOperation(pay({ accountId: 'acc-safe', date: '2027-02-01' }))).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
  });

  it('перемещение с комиссией: комиссия в списаниях, отменяется вместе с ним', async () => {
    const transit = await balance('acc-transit');
    const bank = await balance('acc-bank');
    await api.createFinOperation(pay({ kind: 'transfer', accountId: 'acc-transit', toAccountId: 'acc-bank', amountKop: 980000, feeKop: 20000, category: undefined }));
    expect(await balance('acc-transit')).toBe(transit - 1000000);
    expect(await balance('acc-bank')).toBe(bank + 980000);
    const op = (await api.finance()).operations.find((o) => o.kind === 'transfer' && o.amountKop === 980000)!;
    await api.cancelFinOperation(op.id, 'не та сумма');
    expect(await balance('acc-transit')).toBe(transit);
    expect(await balance('acc-bank')).toBe(bank);
  });

  it('поставку нельзя оплатить до сверки цен и нельзя переплатить', async () => {
    const op = { category: 'Материалы', supplyId: 'sp-2' };
    await expect(api.createFinOperation(pay(op))).rejects.toMatchObject({ code: 'PRICES_NOT_CHECKED' });
    const supply = (await api.materials()).supplies.find((x) => x.id === 'sp-2')!;
    await api.checkSupplyPrices('sp-2', supply.lines.map((l) => ({ lineId: l.id, packPriceKop: 10000 })));
    const total = supply.lines.reduce((n, l) => n + l.packs * 10000, 0);
    await expect(api.createFinOperation(pay({ ...op, amountKop: total + 1 }))).rejects.toMatchObject({ code: 'OVERPAY' });
    await api.createFinOperation(pay({ ...op, amountKop: total }));
    expect((await api.finance()).payables).toEqual([]);
    await expect(api.checkSupplyPrices('sp-2', [])).rejects.toMatchObject({ code: 'ALREADY_PAID' });
  });
});

describe('Материалы', () => {
  it('демо-остатки сходятся с документами', async () => {
    const v = await api.materials();
    for (const m of v.materials) {
      const received = v.supplies.flatMap((x) => x.lines).filter((l) => l.materialId === m.id).reduce((n, l) => n + l.packs * m.packSize, 0);
      const spent = v.moves.filter((x) => x.kind === 'writeoff').flatMap((x) => x.lines).filter((l) => l.materialId === m.id).reduce((n, l) => n + l.qty, 0);
      expect(v.batches.filter((b) => b.materialId === m.id).reduce((n, b) => n + b.qty, 0), m.name).toBe(received - spent);
    }
  });

  it('заказ ассистента → согласование управляющей → приёмка ассистентом', async () => {
    as('assistant');
    const line = { materialId: 'm-artic', packs: 2, lot: 'X1', expiry: '2028-01-31' };
    const supply = { orderId: 'mo-3x', supplier: '', invoiceNo: '9', date: TODAY, warehouseId: 'w-main', lines: [line] };
    await api.createOrder({ supplier: 'Новый', lines: [{ materialId: 'm-artic', packs: 2 }] });
    const order = (await api.materials()).orders[0];
    expect(order.status).toBe('review');
    await expect(api.createSupply({ ...supply, orderId: order.id })).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    await expect(api.createSupply({ ...supply, orderId: undefined, supplier: 'Кто-то' })).rejects.toMatchObject({ code: 'ORDER_REQUIRED' });
    await expect(api.decideOrder(order.id, true)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    as('manager');
    await api.decideOrder(order.id, true);
    as('assistant');
    const before = await qty('m-artic', 'w-main');
    await expect(api.createSupply({ ...supply, orderId: order.id, lines: [{ ...line, packs: 3 }] })).rejects.toMatchObject({ code: 'OVER_ORDER' });
    await expect(api.createSupply({ ...supply, orderId: order.id, lines: [{ ...line, lot: '' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(api.createSupply({ ...supply, orderId: order.id, lines: [{ ...line, expiry: '2027-01-01' }] })).rejects.toMatchObject({ code: 'EXPIRED' });
    await api.createSupply({ ...supply, orderId: order.id });
    expect(await qty('m-artic', 'w-main')).toBe(before + 100);
    expect((await api.materials()).orders[0].status).toBe('received');
  });

  it('перемещение берёт партию с ближайшим сроком', async () => {
    await api.createSupply({ supplier: 'Другой', invoiceNo: '1', date: TODAY, warehouseId: 'w-main', lines: [{ materialId: 'm-artic', packs: 1, lot: 'РАНЬШЕ', expiry: '2027-06-30' }] });
    await api.createStockMove({ kind: 'transfer', fromId: 'w-main', toId: 'w-r1', lines: [{ materialId: 'm-artic', qty: 60 }] });
    const [move] = (await api.materials()).moves;
    expect(move.lines[0].lots.map((l) => [l.lot, l.qty])).toEqual([['РАНЬШЕ', 50], ['A2611', 10]]);
  });

  it('просроченное нельзя переместить, можно только списать', async () => {
    const lines = [{ materialId: 'm-mask', qty: 50 }];
    await expect(api.createStockMove({ kind: 'transfer', fromId: 'w-main', toId: 'w-r1', lines })).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    await expect(api.createStockMove({ kind: 'writeoff', reason: 'Расход на приёмах', fromId: 'w-main', lines })).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    await api.createStockMove({ kind: 'writeoff', reason: 'Истёк срок годности', fromId: 'w-main', lines });
    expect(await qty('m-mask', 'w-main')).toBe(450);
  });

  it('если одной строки не хватает, документ не проводится целиком', async () => {
    const before = await qty('m-glove', 'w-main');
    await expect(
      api.createStockMove({ kind: 'transfer', fromId: 'w-main', toId: 'w-r1', lines: [{ materialId: 'm-glove', qty: 10 }, { materialId: 'm-bond', qty: 99 }] }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    expect(await qty('m-glove', 'w-main')).toBe(before);
  });

  it('отмена поступления: нельзя, если товар двигали; иначе заказ открывается снова', async () => {
    await expect(api.cancelSupply('sp-2', 'ошибка')).rejects.toMatchObject({ code: 'ALREADY_USED' });
    await api.createSupply({ orderId: 'mo-1', supplier: '', invoiceNo: 'МР-78', date: TODAY, warehouseId: 'w-main', lines: [{ materialId: 'm-saliva', packs: 2, lot: 'S', expiry: undefined }] });
    let v = await api.materials();
    expect(v.orders.find((o) => o.id === 'mo-1')!.status).toBe('received');
    await api.cancelSupply(v.supplies[0].id, 'не тот товар');
    v = await api.materials();
    expect(v.orders.find((o) => o.id === 'mo-1')!.status).toBe('partial');
    expect(await qty('m-saliva', 'w-main')).toBe(300);
  });
});
