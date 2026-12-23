/**
 * Демо-сервер финансов и материалов. Правила, которые в бою обязана держать база или сервис,
 * проверяются здесь, а не на экране: права, остаток не ниже нуля, оплата только сверенной поставки,
 * перемещение только годных партий.
 */
import { balanceOf, EXPENSE_CATEGORIES, FEE_CATEGORY, firstNegativeDay, INCOME_CATEGORIES, MATERIALS_CATEGORY, PATIENT_CATEGORY, type FinOperation } from '../../domain/finance';
import {
  allocate,
  availableFor,
  linesTotal,
  type Batch,
  type MaterialOrder,
  type MoveLine,
  type Supply,
  WRITEOFF_REASONS,
} from '../../domain/materials';
import { formatKop } from '../../domain/money';
import { clinicParts, formatDate } from '../../domain/time';
import type { Permission, Receipt } from '../../domain/types';
import { ApiError, type BackofficeApi, type Payable } from '../contract';
import * as bx from './backofficeFixtures';
import { DEMO_NOW, DEMO_TODAY } from './fixtures';

interface Ctx {
  require: (p: Permission) => void;
  can: (p: Permission) => boolean;
  audit: (action: string, details: string) => void;
  nextId: (prefix: string) => string;
  delay: <T>(v: T) => Promise<T>;
  who: () => string;
  receipts: () => Receipt[];
}

const invalid = (message: string) => new ApiError('VALIDATION', message);
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);
const isCount = (n: number) => Number.isInteger(n) && n > 0;

export function createBackofficeMock({ require, can, audit, nextId, delay, who, receipts }: Ctx): BackofficeApi {
  const db = structuredClone({
    ops: bx.finOperations,
    materials: bx.materials,
    warehouses: bx.warehouses,
    suppliers: bx.suppliers,
    batches: bx.batches,
    orders: bx.materialOrders,
    supplies: bx.supplies,
    moves: bx.stockMoves,
  });
  const usedKeys = new Set<string>();
  const docNo = (prefix: string, list: { number: string }[]) => `${prefix}-${String(list.length + 1).padStart(4, '0')}`;

  /** Оплаты пациентов вносит касса; здесь они собраны по дням и счетам, чтобы сверять с Z-отчётом. */
  const patientOps = (): FinOperation[] => {
    const groups = new Map<string, { date: string; accountId: string; amountKop: number; count: number }>();
    for (const r of receipts()) {
      const { date } = clinicParts(r.createdAt);
      if (date < bx.FINANCE_START) continue;
      const byAccount = new Map<string, number>();
      for (const t of r.tenders) {
        const acc = t.method === 'cash' ? 'acc-till' : 'acc-transit';
        byAccount.set(acc, (byAccount.get(acc) ?? 0) + t.amountKop);
      }
      for (const [accountId, amountKop] of byAccount) {
        const key = `${date}-${accountId}`;
        const g = groups.get(key) ?? { date, accountId, amountKop: 0, count: 0 };
        g.amountKop += amountKop;
        g.count += 1;
        groups.set(key, g);
      }
    }
    return [...groups].map(([key, g]) => ({
      id: `auto-${key}`,
      number: 'Касса',
      kind: 'income',
      date: g.date,
      accountId: g.accountId,
      amountKop: g.amountKop,
      category: PATIENT_CATEGORY,
      comment: `Чеков: ${g.count}`,
      auto: true,
      createdBy: 'Система',
      createdAt: DEMO_NOW,
    }));
  };
  const allOps = () => [...db.ops, ...patientOps()];

  const accountName = (id: string) => bx.accounts.find((a) => a.id === id)?.name ?? '—';
  /** Пробуем новый набор операций: ни один счёт не должен уйти в минус ни в один день. */
  const assertNoNegative = (next: FinOperation[], accountIds: string[]) => {
    const all = [...next, ...patientOps()];
    for (const id of new Set(accountIds)) {
      const day = firstNegativeDay(all, id);
      if (day) throw new ApiError('INSUFFICIENT_FUNDS', `Не хватает денег на счёте «${accountName(id)}»: на ${formatDate(day)} остаток стал бы отрицательным.`);
    }
  };

  const paidFor = (supplyId: string) => db.ops.filter((o) => o.supplyId === supplyId && !o.cancelled).reduce((n, o) => n + o.amountKop, 0);
  const payables = (): Payable[] =>
    db.supplies
      .filter((s) => !s.cancelled)
      .map((s) => {
        const totalKop = linesTotal(s.lines) ?? 0;
        return { supplyId: s.id, supplier: s.supplier, invoiceNo: s.invoiceNo, date: s.date, totalKop, dueKop: totalKop - paidFor(s.id), checked: Boolean(s.pricesCheckedAt) };
      })
      .filter((p) => p.dueKop > 0);

  const find = <T extends { id: string }>(list: T[], id: string, what: string): T => {
    const x = list.find((i) => i.id === id);
    if (!x) throw new ApiError('NOT_FOUND', `${what}: запись не найдена.`);
    return x;
  };
  const material = (id: string) => find(db.materials, id, 'Материал');
  const assertNoRepeats = (lines: { materialId: string }[]) => {
    if (lines.length === 0) throw invalid('Добавьте хотя бы один материал.');
    if (new Set(lines.map((l) => l.materialId)).size !== lines.length) throw invalid('Один материал указан в нескольких строках: объедините их.');
  };
  const assertDate = (date: string) => {
    if (!isDate(date)) throw invalid('Укажите дату.');
    if (date > DEMO_TODAY) throw invalid('Дата не может быть в будущем.');
  };

  /** Закупочные цены уходят только тем, у кого есть право: скрывать их на экране недостаточно. */
  const hideCost = <T extends object>(x: T): T => {
    if (can('materials.cost.view')) return x;
    const { packPriceKop: _hidden, ...rest } = x as T & { packPriceKop?: number };
    return rest as T;
  };

  return {
    async finance() {
      require('finance.manage');
      const operations = allOps();
      return delay(
        structuredClone({
          startDate: bx.FINANCE_START,
          accounts: bx.accounts.map((a) => ({ ...a, balanceKop: balanceOf(operations, a.id) })),
          operations: operations.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)),
          payables: payables(),
        }),
      );
    },

    async createFinOperation(input) {
      require('finance.manage');
      if (usedKeys.has(input.idempotencyKey)) return delay(undefined);
      assertDate(input.date);
      if (input.date < bx.FINANCE_START) throw invalid(`Учёт ведётся с ${formatDate(bx.FINANCE_START)}: более ранняя дата недоступна.`);
      if (!isCount(input.amountKop)) throw invalid('Укажите сумму больше нуля.');
      find(bx.accounts, input.accountId, 'Счёт');
      const base = { date: input.date, accountId: input.accountId, createdBy: who(), createdAt: DEMO_NOW };
      const op: FinOperation = {
        ...base,
        id: nextId('fo'),
        number: docNo('Ф', db.ops),
        kind: input.kind,
        amountKop: input.amountKop,
        counterparty: input.counterparty?.trim() || undefined,
        comment: input.comment?.trim() || undefined,
      };
      const added = [op];

      if (input.kind === 'transfer') {
        if (!input.toAccountId) throw invalid('Укажите, на какой счёт перемещаете.');
        find(bx.accounts, input.toAccountId, 'Счёт');
        if (input.toAccountId === input.accountId) throw invalid('Счета должны быть разными.');
        op.toAccountId = input.toAccountId;
        const fee = input.feeKop ?? 0;
        if (fee < 0 || !Number.isInteger(fee)) throw invalid('Комиссия указана неверно.');
        if (fee > 0) added.push({ ...base, id: nextId('fo'), number: docNo('Ф', [...db.ops, op]), kind: 'expense', amountKop: fee, category: FEE_CATEGORY, transferId: op.id, comment: `К перемещению ${op.number}` });
      } else {
        const allowed = input.kind === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
        if (!input.category || !allowed.includes(input.category)) throw invalid('Выберите статью.');
        op.category = input.category;
        if (input.category === 'Прочее' && !op.comment) throw invalid('Для статьи «Прочее» напишите комментарий.');
        if (input.supplyId) {
          if (input.kind !== 'expense' || input.category !== MATERIALS_CATEGORY) throw invalid('Поставку можно оплатить только статьёй «Материалы».');
          const p = payables().find((x) => x.supplyId === input.supplyId);
          if (!p) throw new ApiError('ALREADY_PAID', 'Эта поставка уже оплачена или отменена.');
          if (!p.checked) throw new ApiError('PRICES_NOT_CHECKED', 'Сначала сверьте цены поставки с накладной в разделе «Материалы».');
          if (input.amountKop > p.dueKop) throw new ApiError('OVERPAY', `По накладной № ${p.invoiceNo} осталось оплатить ${formatKop(p.dueKop)}.`);
          if (input.date < p.date) throw invalid('Оплата не может быть раньше поставки. Предоплату проведите без привязки к поставке.');
          op.supplyId = input.supplyId;
          op.counterparty = p.supplier;
        }
      }
      const next = [...db.ops, ...added];
      assertNoNegative(next, [op.accountId]);
      db.ops = next;
      usedKeys.add(input.idempotencyKey);
      audit('finance.created', `${op.number}, ${op.kind}, ${formatKop(op.amountKop)}`);
      return delay(undefined);
    },

    async cancelFinOperation(id, reason) {
      require('finance.manage');
      if (id.startsWith('auto-')) throw new ApiError('AUTO_OPERATION', 'Оплаты пациентов меняются только через кассу: возвратом или чеком коррекции.');
      const op = find(db.ops, id, 'Операция');
      if (op.cancelled) throw new ApiError('INVALID_STATUS', 'Операция уже отменена.');
      if (op.transferId) throw invalid('Комиссия отменяется вместе с перемещением.');
      if (!reason.trim()) throw invalid('Укажите причину отмены.');
      const mark = { at: DEMO_NOW, by: who(), reason: reason.trim() };
      const next = db.ops.map((o) => (o.id === id || o.transferId === id ? { ...o, cancelled: mark } : o));
      assertNoNegative(next, [op.accountId, op.toAccountId ?? op.accountId]);
      db.ops = next;
      audit('finance.cancelled', `${op.number}: ${mark.reason}`);
      return delay(undefined);
    },

    async materials() {
      require('materials.manage');
      return delay(
        structuredClone({
          materials: db.materials.map(hideCost),
          warehouses: db.warehouses,
          suppliers: db.suppliers,
          batches: db.batches.filter((b) => b.qty > 0).map(hideCost),
          orders: db.orders.map((o) => ({ ...o, lines: o.lines.map(hideCost) })).reverse(),
          supplies: db.supplies.map((s) => ({ ...s, lines: s.lines.map(hideCost) })).reverse(),
          moves: [...db.moves].reverse(),
        }),
      );
    },

    async addMaterial(input) {
      require('materials.manage');
      const name = input.name.trim();
      if (!name || !input.category.trim() || !input.unit.trim() || !input.packUnit.trim()) throw invalid('Заполните название, группу, единицу и упаковку.');
      if (!isCount(input.packSize)) throw invalid('В упаковке должна быть хотя бы одна единица.');
      if (!Number.isInteger(input.minQty) || input.minQty < 0) throw invalid('Минимальный остаток: целое число от нуля.');
      if (db.materials.some((m) => m.name.toLowerCase() === name.toLowerCase())) throw new ApiError('DUPLICATE', 'Такой материал уже есть в справочнике.');
      db.materials.push({ ...input, name, category: input.category.trim(), unit: input.unit.trim(), packUnit: input.packUnit.trim(), id: nextId('m'), packPriceKop: 0 });
      audit('material.created', name);
      return delay(undefined);
    },

    async addWarehouse(raw) {
      require('materials.manage');
      const name = raw.trim();
      if (!name) throw invalid('Назовите склад.');
      if (db.warehouses.some((w) => w.name.toLowerCase() === name.toLowerCase())) throw new ApiError('DUPLICATE', 'Склад с таким названием уже есть.');
      db.warehouses.push({ id: nextId('w'), name });
      audit('warehouse.created', name);
      return delay(undefined);
    },

    async createOrder({ supplier, comment, lines }) {
      require('materials.manage');
      if (!supplier.trim()) throw invalid('Укажите поставщика.');
      assertNoRepeats(lines);
      if (lines.some((l) => !isCount(l.packs))) throw invalid('Количество упаковок: целое число больше нуля.');
      // Заказ управляющей согласования не ждёт: согласует его она же.
      const own = can('materials.cost.view');
      const order: MaterialOrder = {
        id: nextId('mo'),
        number: docNo('З', db.orders),
        supplier: supplier.trim(),
        status: own ? 'approved' : 'review',
        lines: lines.map((l) => ({ materialId: l.materialId, packs: l.packs, receivedPacks: 0, packPriceKop: material(l.materialId).packPriceKop ?? 0 })),
        comment: comment?.trim() || undefined,
        createdAt: DEMO_NOW,
        createdBy: who(),
        ...(own && { decidedAt: DEMO_NOW, decidedBy: who() }),
      };
      db.orders.push(order);
      if (!db.suppliers.includes(order.supplier)) db.suppliers.push(order.supplier);
      audit('order.created', order.number);
      return delay(undefined);
    },

    async decideOrder(id, approve, reason) {
      require('materials.cost.view');
      const o = find(db.orders, id, 'Заказ');
      if (o.status !== 'review') throw new ApiError('INVALID_STATUS', 'Заказ уже рассмотрен.');
      if (!approve && !reason?.trim()) throw invalid('Укажите, почему заказ отклонён.');
      o.status = approve ? 'approved' : 'rejected';
      o.decidedAt = DEMO_NOW;
      o.decidedBy = who();
      o.reason = approve ? undefined : reason!.trim();
      audit(approve ? 'order.approved' : 'order.rejected', o.number);
      return delay(undefined);
    },

    async cancelOrder(id, reason) {
      require('materials.manage');
      const o = find(db.orders, id, 'Заказ');
      // После согласования заказ уже мог уйти поставщику: отменяет только управляющая.
      if (o.status !== 'review') require('materials.cost.view');
      if (!['review', 'approved', 'partial'].includes(o.status)) throw new ApiError('INVALID_STATUS', 'Этот заказ уже закрыт.');
      if (!reason.trim()) throw invalid('Укажите причину.');
      // Частично полученный заказ закрывается: остаток больше не ждём, полученное остаётся.
      o.status = o.status === 'partial' ? 'received' : 'cancelled';
      o.reason = reason.trim();
      audit('order.cancelled', `${o.number}: ${o.reason}`);
      return delay(undefined);
    },

    async createSupply(input) {
      require('materials.manage');
      const order = input.orderId ? find(db.orders, input.orderId, 'Заказ') : undefined;
      // Без заказа товар принимает только управляющая: иначе в обход согласования можно купить что угодно.
      if (!order && !can('materials.cost.view')) throw new ApiError('ORDER_REQUIRED', 'Принять товар можно только по согласованному заказу.');
      if (order && order.status !== 'approved' && order.status !== 'partial') throw new ApiError('INVALID_STATUS', 'По этому заказу принимать нельзя: он не согласован или уже закрыт.');
      assertDate(input.date);
      find(db.warehouses, input.warehouseId, 'Склад');
      const supplier = order?.supplier ?? input.supplier.trim();
      const invoiceNo = input.invoiceNo.trim();
      if (!supplier) throw invalid('Укажите поставщика.');
      if (!invoiceNo) throw invalid('Укажите номер накладной.');
      if (db.supplies.some((s) => !s.cancelled && s.supplier === supplier && s.invoiceNo === invoiceNo)) throw new ApiError('DUPLICATE', `Накладная № ${invoiceNo} этого поставщика уже принята.`);
      if (input.lines.length === 0) throw invalid('Укажите, что получено.');
      const got = new Map<string, number>();
      for (const l of input.lines) {
        const m = material(l.materialId);
        if (!isCount(l.packs)) throw invalid(`${m.name}: укажите целое число упаковок.`);
        if (m.medicine && (!l.lot.trim() || !l.expiry)) throw invalid(`${m.name}: для лекарства обязательны серия и срок годности.`);
        if (l.expiry && !isDate(l.expiry)) throw invalid(`${m.name}: срок годности указан неверно.`);
        if (l.expiry && l.expiry < DEMO_TODAY) throw new ApiError('EXPIRED', `${m.name}: срок годности истёк, такой товар не принимаем.`);
        got.set(m.id, (got.get(m.id) ?? 0) + l.packs);
      }
      if (order) {
        for (const [id, packs] of got) {
          const line = order.lines.find((l) => l.materialId === id);
          const left = line ? line.packs - line.receivedPacks : 0;
          if (packs > left) throw new ApiError('OVER_ORDER', `${material(id).name}: по заказу осталось принять ${left} уп. Лишнее верните или закажите отдельно.`);
        }
      }
      const supply: Supply = {
        id: nextId('sp'),
        number: docNo('П', db.supplies),
        date: input.date,
        supplier,
        invoiceNo,
        orderId: order?.id,
        warehouseId: input.warehouseId,
        lines: input.lines.map((l) => ({
          id: nextId('sl'),
          materialId: l.materialId,
          packs: l.packs,
          lot: l.lot.trim(),
          expiry: l.expiry || undefined,
          packPriceKop: order?.lines.find((x) => x.materialId === l.materialId)?.packPriceKop ?? material(l.materialId).packPriceKop ?? 0,
        })),
        createdBy: who(),
        createdAt: DEMO_NOW,
      };
      for (const l of supply.lines) {
        db.batches.push({ id: nextId('b'), materialId: l.materialId, warehouseId: supply.warehouseId, lot: l.lot, expiry: l.expiry, qty: l.packs * material(l.materialId).packSize, packPriceKop: l.packPriceKop, supplyLineId: l.id });
      }
      if (order) {
        for (const l of order.lines) l.receivedPacks += got.get(l.materialId) ?? 0;
        order.status = order.lines.every((l) => l.receivedPacks >= l.packs) ? 'received' : 'partial';
      }
      db.supplies.push(supply);
      if (!db.suppliers.includes(supplier)) db.suppliers.push(supplier);
      audit('supply.created', `${supply.number}, накладная ${invoiceNo}`);
      return delay(undefined);
    },

    async checkSupplyPrices(id, prices) {
      require('materials.cost.view');
      const s = find(db.supplies, id, 'Поступление');
      if (s.cancelled) throw new ApiError('INVALID_STATUS', 'Поступление отменено.');
      if (paidFor(id) > 0) throw new ApiError('ALREADY_PAID', 'Поставка уже оплачена: сначала отмените оплату в «Финансах».');
      const next = s.lines.map((l) => {
        const p = prices.find((x) => x.lineId === l.id)?.packPriceKop;
        if (p === undefined || !isCount(p)) throw invalid(`${material(l.materialId).name}: укажите цену упаковки.`);
        return { ...l, packPriceKop: p };
      });
      s.lines = next;
      s.pricesCheckedAt = DEMO_NOW;
      for (const l of next) {
        for (const b of db.batches) if (b.supplyLineId === l.id) b.packPriceKop = l.packPriceKop;
        material(l.materialId).packPriceKop = l.packPriceKop;
      }
      audit('supply.prices_checked', s.number);
      return delay(undefined);
    },

    async cancelSupply(id, reason) {
      require('materials.cost.view');
      const s = find(db.supplies, id, 'Поступление');
      if (s.cancelled) throw new ApiError('INVALID_STATUS', 'Поступление уже отменено.');
      if (!reason.trim()) throw invalid('Укажите причину отмены.');
      if (paidFor(id) > 0) throw new ApiError('ALREADY_PAID', 'Поставка оплачена: сначала отмените оплату в «Финансах».');
      const own: Batch[] = [];
      for (const l of s.lines) {
        const b = db.batches.find((x) => x.supplyLineId === l.id && x.warehouseId === s.warehouseId);
        if (!b || b.qty !== l.packs * material(l.materialId).packSize) throw new ApiError('ALREADY_USED', `${material(l.materialId).name}: товар уже перемещали или списывали, отменить поступление нельзя.`);
        own.push(b);
      }
      db.batches = db.batches.filter((b) => !own.includes(b));
      const order = db.orders.find((o) => o.id === s.orderId);
      if (order) {
        for (const l of s.lines) order.lines.find((x) => x.materialId === l.materialId)!.receivedPacks -= l.packs;
        order.status = order.lines.some((l) => l.receivedPacks > 0) ? 'partial' : 'approved';
      }
      s.cancelled = { at: DEMO_NOW, by: who(), reason: reason.trim() };
      audit('supply.cancelled', `${s.number}: ${s.cancelled.reason}`);
      return delay(undefined);
    },

    async createStockMove({ kind, fromId, toId, reason, lines }) {
      require('materials.manage');
      const from = find(db.warehouses, fromId, 'Склад');
      if (kind === 'transfer') {
        if (!toId) throw invalid('Укажите, на какой склад перемещаете.');
        find(db.warehouses, toId, 'Склад');
        if (toId === fromId) throw invalid('Склады должны быть разными.');
      } else if (!reason || !WRITEOFF_REASONS.includes(reason)) throw invalid('Укажите причину списания.');
      assertNoRepeats(lines);
      // Сначала проверяем все строки, потом меняем остатки: документ проводится целиком или никак.
      const plan = lines.map((l) => {
        const m = material(l.materialId);
        if (!isCount(l.qty)) throw invalid(`${m.name}: укажите целое количество.`);
        const picked = allocate(availableFor(db.batches, fromId, m.id, DEMO_TODAY, kind, reason), l.qty);
        if (!picked) throw new ApiError('INSUFFICIENT_STOCK', `${m.name}: на складе «${from.name}» нет столько подходящего товара.`);
        return { m, qty: l.qty, picked };
      });
      const moved: MoveLine[] = plan.map(({ m, qty, picked }) => ({ materialId: m.id, qty, lots: picked.map((p) => ({ lot: p.batch.lot, expiry: p.batch.expiry, qty: p.qty })) }));
      for (const { picked } of plan) {
        for (const { batch, qty } of picked) {
          batch.qty -= qty;
          if (kind !== 'transfer') continue;
          const same = db.batches.find((b) => b.warehouseId === toId && b.supplyLineId === batch.supplyLineId && b.materialId === batch.materialId && b.lot === batch.lot);
          if (same) same.qty += qty;
          else db.batches.push({ ...batch, id: nextId('b'), warehouseId: toId!, qty });
        }
      }
      const move = { id: nextId('mv'), number: docNo('М', db.moves), kind, date: DEMO_TODAY, fromId, toId: kind === 'transfer' ? toId : undefined, reason: kind === 'writeoff' ? reason : undefined, lines: moved, createdBy: who(), createdAt: DEMO_NOW };
      db.moves.push(move);
      audit(`stock.${kind}`, move.number);
      return delay(undefined);
    },
  };
}
