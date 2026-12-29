import { beforeEach, describe, expect, it, vi } from 'vitest';
import { foundHints, inventoryDiff } from '../../domain/materials';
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
    await api.pay({ appointmentId: visit.appointmentId, expectedDueKop: due, idempotencyKey: 'p', tenders: [{ kind: 'cash', amountKop: 100000 }, { kind: 'card', amountKop: due - 100000 }] });
    expect(await balance('acc-till')).toBe(till + 100000);
    expect(await balance('acc-transit')).toBe(transit + due - 100000);
  });

  it('у кассы каждого кабинета свой счёт: наличные второй кассы первую не трогают', async () => {
    const [first, second] = (await api.finance()).accounts.filter((a) => a.kind === 'till');
    expect([first.name, second.name]).toEqual(['Касса: Кабинет 1', 'Касса: Кабинет 2']);
    const [visit] = await api.toPay();
    const due = (await api.paymentContext(visit.appointmentId)).lines.reduce((n, l) => n + l.dueKop, 0);
    await api.selectRegister('r2');
    await api.openCashShift();
    await api.pay({ appointmentId: visit.appointmentId, expectedDueKop: due, idempotencyKey: 'p2', tenders: [{ kind: 'cash', amountKop: due }] });
    expect(await balance(first.id)).toBe(first.balanceKop);
    expect(await balance(second.id)).toBe(second.balanceKop + due);
    await expect(api.createFinOperation(pay({ accountId: second.id, amountKop: second.balanceKop + due + 1 }))).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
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

  it('минус по кассе из-за возврата пациенту не мешает внести в неё деньги', async () => {
    const { firstNegativeDay } = await import('../../domain/finance');
    const op = (kind: 'income' | 'expense', amountKop: number) => ({ id: '', number: '', kind, date: TODAY, accountId: 'a', amountKop, createdBy: '', createdAt: '' });
    const refunded = [op('income', -30000)];
    expect(firstNegativeDay([...refunded, op('income', 10000)], 'a', refunded)).toBeNull();
    expect(firstNegativeDay([...refunded, op('expense', 1)], 'a', refunded)).toBe(TODAY);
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
    expect((await api.finance()).payables.every((p) => p.dueKop === 0)).toBe(true);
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
    await api.createOrder({ idempotencyKey: `k${++key}`, supplier: 'Новый', lines: [{ materialId: 'm-artic', packs: 2 }] });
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
    await api.createStockMove({ idempotencyKey: `k${++key}`, kind: 'transfer', fromId: 'w-main', toId: 'w-r1', lines: [{ materialId: 'm-artic', qty: 60 }] });
    const [move] = (await api.materials()).moves;
    expect(move.lines[0].lots.map((l) => [l.lot, l.qty])).toEqual([['РАНЬШЕ', 50], ['A2611', 10]]);
  });

  it('повтор с тем же ключом не списывает товар и не создаёт заказ дважды', async () => {
    const before = await qty('m-glove', 'w-r1');
    const move = { idempotencyKey: 'same', kind: 'writeoff' as const, reason: 'Расход на приёмах', fromId: 'w-r1', lines: [{ materialId: 'm-glove', qty: 5 }] };
    await api.createStockMove(move);
    await api.createStockMove(move);
    expect(await qty('m-glove', 'w-r1')).toBe(before - 5);
    const orders = (await api.materials()).orders.length;
    const order = { idempotencyKey: 'order', supplier: 'Новый', lines: [{ materialId: 'm-glove', packs: 1 }] };
    await api.createOrder(order);
    await api.createOrder(order);
    expect((await api.materials()).orders.length).toBe(orders + 1);
  });

  it('просроченное нельзя переместить, можно только списать', async () => {
    const lines = [{ materialId: 'm-mask', qty: 50 }];
    await expect(api.createStockMove({ idempotencyKey: `k${++key}`, kind: 'transfer', fromId: 'w-main', toId: 'w-r1', lines })).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    await expect(api.createStockMove({ idempotencyKey: `k${++key}`, kind: 'writeoff', reason: 'Расход на приёмах', fromId: 'w-main', lines })).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    await api.createStockMove({ idempotencyKey: `k${++key}`, kind: 'writeoff', reason: 'Истёк срок годности', fromId: 'w-main', lines });
    expect(await qty('m-mask', 'w-main')).toBe(450);
  });

  it('если одной строки не хватает, документ не проводится целиком', async () => {
    const before = await qty('m-glove', 'w-main');
    await expect(
      api.createStockMove({ idempotencyKey: `k${++key}`, kind: 'transfer', fromId: 'w-main', toId: 'w-r1', lines: [{ materialId: 'm-glove', qty: 10 }, { materialId: 'm-bond', qty: 99 }] }),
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

describe('Исправление ошибок и контроль', () => {
  const takeGloves = (n: number) => api.createStockMove({ idempotencyKey: `k${++key}`, kind: 'writeoff', reason: 'Расход на приёмах', fromId: 'w-r1', lines: [{ materialId: 'm-glove', qty: n }] });

  it('отмена списания возвращает остаток в ту же партию; дважды отменить нельзя', async () => {
    await takeGloves(10);
    expect(await qty('m-glove', 'w-r1')).toBe(40);
    const id = (await api.materials()).moves[0].id;
    await api.cancelStockMove(id, 'не то количество');
    expect(await qty('m-glove', 'w-r1')).toBe(50);
    await expect(api.cancelStockMove(id, 'ещё раз')).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });

  it('перемещение не отменить, если товар уже израсходован', async () => {
    await takeGloves(45);
    await expect(api.cancelStockMove('mv-3', 'ошибка')).rejects.toMatchObject({ code: 'ALREADY_USED' });
    expect(await qty('m-glove', 'w-main')).toBe(200);
  });

  it('отмена перемещения возвращает товар на прежний склад', async () => {
    await api.cancelStockMove('mv-3', 'не тот кабинет');
    expect(await qty('m-glove', 'w-main')).toBe(250);
    expect(await qty('m-glove', 'w-r1')).toBe(0);
  });

  it('ассистент отменяет только свой документ за сегодня', async () => {
    await takeGloves(1);
    as('assistant');
    const foreign = (await api.materials()).moves[0].id;
    await expect(api.cancelStockMove(foreign, 'x')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await expect(api.cancelStockMove('mv-6', 'x')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    await takeGloves(1);
    await api.cancelStockMove((await api.materials()).moves[0].id, 'ошибся');
    expect(await qty('m-glove', 'w-r1')).toBe(49);
  });

  /** Черновик по складу, где посчитано всё; patch — сколько нашли вместо учётного. */
  const counted = async (warehouseId: string, patch: Record<string, number> = {}) => {
    const v = await api.materials();
    const { id } = await api.createInventory({ warehouseId, responsibleId: v.responsibles[0].id, idempotencyKey: `inv${++key}` });
    await api.saveInventoryCounts(id, v.batches.filter((b) => b.warehouseId === warehouseId).map((b) => ({ batchId: b.id, countedQty: patch[b.materialId] ?? b.qty })));
    return id;
  };
  const inventory = async (id: string) => (await api.materials()).inventories.find((i) => i.id === id)!;

  it('ассистент считает и проводит сам; остатки меняет только проведение', async () => {
    as('assistant');
    const responsibleId = (await api.materials()).responsibles[0].id;
    const draft = await api.createInventory({ warehouseId: 'w-r2', responsibleId, idempotencyKey: 'blind' });
    // Пока посчитано не всё, учётного остатка в документе нет.
    expect(JSON.stringify(await inventory(draft.id))).not.toContain('expectedQty');
    const id = await counted('w-r1', { 'm-glove': 42 });
    const inv = await inventory(id);
    expect(inv).toMatchObject({ number: 'И-0004', status: 'draft' });
    expect(inv.lines.find((l) => l.materialId === 'm-glove')).toMatchObject({ expectedQty: 50, countedQty: 42 });
    expect(JSON.stringify(inv)).not.toContain('packPriceKop');
    expect(await qty('m-glove', 'w-r1')).toBe(50);
    await expect(api.applyInventory(id)).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await qty('m-glove', 'w-r1')).toBe(50);
    await api.applyInventory(id, 'Расход не записали');
    expect(await qty('m-glove', 'w-r1')).toBe(42);
    await expect(api.applyInventory(id)).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    await expect(api.saveInventoryCounts(id, [])).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    await expect(api.cancelInventory(id, 'x')).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    // Более ранний документ этого склада уже нельзя отменить: остаток подтверждён подсчётом.
    as('manager');
    await expect(api.cancelStockMove('mv-3', 'поздно')).rejects.toMatchObject({ code: 'ALREADY_COUNTED' });
  });

  it('если после подсчёта товар взяли, пересчитать нужно только эту партию', async () => {
    const id = await counted('w-r1');
    await takeGloves(5);
    await expect(api.applyInventory(id)).rejects.toMatchObject({ code: 'STOCK_CHANGED' });
    const stale = (await inventory(id)).lines.filter((l) => l.recount);
    expect(stale.map((l) => l.materialId)).toEqual(['m-glove']);
    await api.saveInventoryCounts(id, [{ batchId: stale[0].batchId, countedQty: 44 }]);
    await api.applyInventory(id, 'Расход не записали');
    expect(await qty('m-glove', 'w-r1')).toBe(44);
  });

  it('провести можно, только когда посчитана каждая партия; цифру можно стереть', async () => {
    const id = await counted('w-r1');
    const [first] = (await inventory(id)).lines;
    await expect(api.saveInventoryCounts(id, [{ batchId: first.batchId, countedQty: -1 }])).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(api.saveInventoryCounts(id, [{ batchId: 'b-1', countedQty: 1 }])).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await api.saveInventoryCounts(id, [{ batchId: first.batchId, countedQty: null }]);
    await expect(api.applyInventory(id)).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('по складу открыта одна инвентаризация; повтор запроса не создаёт вторую; отменённая остаётся в списке', async () => {
    const responsibleId = (await api.materials()).responsibles[0].id;
    const input = { warehouseId: 'w-r1', responsibleId, idempotencyKey: 'same' };
    const { id } = await api.createInventory(input);
    expect((await api.createInventory(input)).id).toBe(id);
    await expect(api.createInventory({ ...input, idempotencyKey: 'other' })).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    await expect(api.createInventory({ ...input, warehouseId: 'w-r2', responsibleId: 'd-orlova', idempotencyKey: 'x' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.cancelInventory(id, 'не тот склад');
    expect(await inventory(id)).toMatchObject({ number: 'И-0003', status: 'cancelled', cancelled: { reason: 'не тот склад' } });
    await api.createInventory({ ...input, idempotencyKey: 'again' });
  });

  it('документ из демо проводится: недостача и излишек считаются отдельно', async () => {
    const v = await api.materials();
    const inv = v.inventories.find((i) => i.id === 'inv-2')!;
    expect(inventoryDiff(inv, v.materials)).toEqual({ short: 2, over: 1, shortKop: 8800 + 55000, overKop: 2700 });
    await api.applyInventory('inv-2', 'Расход не записали');
    expect(await qty('m-glove', 'w-main')).toBe(192);
    expect(await qty('m-needle', 'w-main')).toBe(203);
    expect(await qty('m-file', 'w-main')).toBe(17);
    expect(await qty('m-bond', 'w-main')).toBe(3);
    const after = await api.materials();
    const [writeoff] = after.moves;
    const [receipt] = after.receipts;
    expect(after.inventories.find((i) => i.id === 'inv-2')).toMatchObject({ writeoffId: writeoff.id, receiptId: receipt.id, found: [{ lot: 'B1204' }] });
    expect(writeoff).toMatchObject({ kind: 'writeoff', reason: 'Недостача', cause: 'Расход не записали', inventoryId: 'inv-2' });
    expect(writeoff.lines.map((l) => [l.materialId, l.qty]).sort()).toEqual([['m-file', 1], ['m-glove', 8]]);
    expect(receipt.lines.map((l) => [l.materialId, l.qty, Boolean(l.batchId)])).toEqual([['m-needle', 3, true], ['m-bond', 1, false]]);
    // Списание по инвентаризации отдельно не отменяют: иначе остаток разойдётся с подсчётом.
    await expect(api.cancelStockMove(writeoff.id, 'x')).rejects.toMatchObject({ code: 'ALREADY_COUNTED' });
    // В отчёте о расходе расхождение стоит один раз: 8 пар не хватает.
    const report = await api.report({ name: 'materials', from: TODAY, to: TODAY });
    expect(report.sections[0].rows.find((r) => String(r[0]).startsWith('Перчатки'))![5]).toBe(8);
  });

  it('если партии нет совсем, она целиком уходит в списание; без расхождений документов нет', async () => {
    const gone = await counted('w-r1', { 'm-glove': 0 });
    await api.applyInventory(gone, 'Причина не установлена');
    const v = await api.materials();
    expect(v.moves[0].lines).toMatchObject([{ materialId: 'm-glove', qty: 50 }]);
    expect(await qty('m-glove', 'w-r1')).toBe(0);
    const before = v.moves.length;
    const clean = await counted('w-r2');
    await api.applyInventory(clean);
    const after = await api.materials();
    expect(after.moves).toHaveLength(before);
    expect(after.receipts).toHaveLength(0);
  });

  it('найденная партия встаёт на учёт отдельным документом оприходования, и только при проведении', async () => {
    as('assistant');
    const id = await counted('w-r1');
    const found = { materialId: 'm-comp', qty: 5, lot: ' X-1 ', expiry: '2028-01-31', idempotencyKey: 'f1' };
    await api.addFoundBatch(id, found);
    await api.addFoundBatch(id, found);
    expect((await inventory(id)).found).toHaveLength(1);
    expect(await qty('m-comp', 'w-r1')).toBe(0);
    await api.applyInventory(id);
    expect(await qty('m-comp', 'w-r1')).toBe(5);
    const v = await api.materials();
    expect(v.receipts[0]).toMatchObject({ number: 'ОП-0001', inventoryId: id, warehouseId: 'w-r1', lines: [{ materialId: 'm-comp', qty: 5, lot: 'X-1' }] });
    expect((await inventory(id)).receiptId).toBe(v.receipts[0].id);
    expect(JSON.stringify(v)).not.toContain('packPriceKop');
    await expect(api.addFoundBatch(id, { ...found, idempotencyKey: 'f2' })).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });

  it('цена находки: по последней поставке, управляющая исправляет её и в остатке, который успели переместить', async () => {
    const id = await counted('w-r1');
    await api.addFoundBatch(id, { materialId: 'm-comp', qty: 5, lot: 'X-1', idempotencyKey: 'f1' });
    await api.applyInventory(id);
    const [doc] = (await api.materials()).receipts;
    expect(doc.lines[0].packPriceKop).toBe(290000);
    expect(doc.pricesCheckedAt).toBeUndefined();
    await api.createStockMove({ kind: 'transfer', fromId: 'w-r1', toId: 'w-r2', lines: [{ materialId: 'm-comp', qty: 2 }], idempotencyKey: 'mv' });
    as('assistant');
    await expect(api.checkReceiptPrices(doc.id, [])).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    as('manager');
    await expect(api.checkReceiptPrices(doc.id, [])).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.checkReceiptPrices(doc.id, [{ lineId: doc.lines[0].id, packPriceKop: 100000 }]);
    const v = await api.materials();
    expect(v.batches.filter((b) => b.lot === 'X-1').map((b) => [b.qty, b.packPriceKop])).toEqual([[3, 100000], [2, 100000]]);
    expect(v.materials.find((m) => m.id === 'm-comp')!.packPriceKop).toBe(290000);
  });

  it('находкой нельзя назвать партию из списка; лекарству нужны серия и срок; лишнюю строку можно убрать', async () => {
    const id = await counted('w-r1');
    const add = (p: object) => api.addFoundBatch(id, { materialId: 'm-artic', qty: 5, lot: 'ZZ', expiry: '2028-01-31', idempotencyKey: `f${++key}`, ...p });
    await expect(add({ lot: 'a2611' })).rejects.toMatchObject({ code: 'DUPLICATE' });
    await expect(add({ lot: '' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(add({ expiry: undefined })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(add({ qty: 0 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await add({});
    await expect(add({ lot: 'zz' })).rejects.toMatchObject({ code: 'DUPLICATE' });
    await api.removeFoundBatch(id, (await inventory(id)).found[0].id);
    await api.applyInventory(id);
    expect((await api.materials()).receipts).toHaveLength(0);
  });

  it('если найденную партию успели переместить на склад документом, она не считается дважды', async () => {
    const id = await counted('w-r1');
    await api.addFoundBatch(id, { materialId: 'm-comp', qty: 2, lot: 'C7781', idempotencyKey: 'f1' });
    await api.createStockMove({ kind: 'transfer', fromId: 'w-main', toId: 'w-r1', lines: [{ materialId: 'm-comp', qty: 2 }], idempotencyKey: 'mv' });
    const moved = (await inventory(id)).lines.find((l) => l.materialId === 'm-comp')!;
    await api.saveInventoryCounts(id, [{ batchId: moved.batchId, countedQty: 2 }]);
    await expect(api.applyInventory(id)).rejects.toMatchObject({ code: 'STOCK_CHANGED' });
    await api.removeFoundBatch(id, (await inventory(id)).found[0].id);
    await api.applyInventory(id);
    expect(await qty('m-comp', 'w-r1')).toBe(2);
  });

  it('на пустом складе инвентаризация ставит на учёт всё найденное; пустой документ не проводится', async () => {
    await api.addWarehouse('Кабинет 3');
    const v = await api.materials();
    const warehouseId = v.warehouses.at(-1)!.id;
    const { id } = await api.createInventory({ warehouseId, responsibleId: v.responsibles[0].id, idempotencyKey: 'e' });
    await expect(api.applyInventory(id)).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.addFoundBatch(id, { materialId: 'm-mask', qty: 7, lot: '', idempotencyKey: 'f1' });
    await api.applyInventory(id);
    expect(await qty('m-mask', warehouseId)).toBe(7);
  });

  it('подсказывает, если находка похожа на неоформленное перемещение или непринятую поставку', async () => {
    const v = await api.materials();
    expect(foundHints({ materialId: 'm-comp', lot: 'c7781' }, 'w-r1', v.batches, v.orders)).toEqual({ otherWarehouseIds: ['w-main'], orders: [] });
    expect(foundHints({ materialId: 'm-saliva', lot: '' }, 'w-r1', v.batches, v.orders)).toEqual({ otherWarehouseIds: [], orders: ['З-0001'] });
  });

  it('у материала меняется минимум, но не размер упаковки', async () => {
    await api.updateMaterial('m-glove', { name: 'Перчатки', category: 'Расходные', minQty: 100, ...({ packSize: 1 } as object) });
    expect((await api.materials()).materials.find((m) => m.id === 'm-glove')).toMatchObject({ name: 'Перчатки', minQty: 100, packSize: 50 });
  });

  it('в закрытом периоде нельзя добавить и отменить операцию; открыть можно с причиной', async () => {
    await expect(api.closePeriod(TODAY)).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.closePeriod('2027-02-07');
    await expect(api.createFinOperation(pay({ date: '2027-02-07' }))).rejects.toMatchObject({ code: 'PERIOD_CLOSED' });
    await expect(api.cancelFinOperation('fo-6', 'ошибка')).rejects.toMatchObject({ code: 'PERIOD_CLOSED' });
    await api.createFinOperation(pay({}));
    await expect(api.reopenPeriod(' ')).rejects.toMatchObject({ code: 'VALIDATION' });
    await api.reopenPeriod('нашли чек');
    await api.cancelFinOperation('fo-6', 'ошибка');
  });

  it('предоплата зачитывается в сверенную поставку и не списывается со счёта второй раз', async () => {
    await expect(api.offsetPrepayment('sp-2')).rejects.toMatchObject({ code: 'PRICES_NOT_CHECKED' });
    const lines = (await api.materials()).supplies.find((x) => x.id === 'sp-2')!.lines.map((l) => ({ lineId: l.id, packPriceKop: l.packPriceKop! }));
    await api.checkSupplyPrices('sp-2', lines);
    const bank = await balance('acc-bank');
    await api.offsetPrepayment('sp-2');
    let f = await api.finance();
    expect(f.payables.find((p) => p.supplyId === 'sp-2')).toMatchObject({ dueKop: 385000, offsetKop: 300000 });
    expect(f.prepayments).toEqual([]);
    expect(await balance('acc-bank')).toBe(bank);
    await expect(api.offsetPrepayment('sp-2')).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    await api.cancelFinOperation('fo-9', 'поставщик вернул деньги');
    f = await api.finance();
    expect(f.payables.find((p) => p.supplyId === 'sp-2')).toMatchObject({ dueKop: 685000, offsetKop: 0 });
  });

  it('предоплата без поставщика не проводится', async () => {
    await expect(api.createFinOperation(pay({ category: 'Материалы' }))).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});
