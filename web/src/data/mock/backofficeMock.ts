/**
 * Демо-сервер финансов и материалов. Правила, которые в бою обязана держать база или сервис,
 * проверяются здесь, а не на экране: права, остаток не ниже нуля, оплата только сверенной поставки,
 * заказ не меньше полученного.
 */
import { balanceOf, EXPENSE_CATEGORIES, firstNegativeDay, INCOME_CATEGORIES, MATERIALS_CATEGORY, PATIENT_CATEGORY, type FinOperation } from '../../domain/finance';
import {
  allCounted,
  allocate,
  linesTotal,
  type Batch,
  type CountLine,
  type FoundLine,
  type Inventory,
  inStock,
  isCounted,
  isEmail,
  isOpenOrder,
  kindOf,
  orderLetter,
  sumQty,
  type MaterialOrder,
  type MoveLine,
  type StockMove,
  type ReceiptLine,
  SHORTAGE_CAUSES,
  type StockReceipt,
  WRITEOFF_SHORTAGE,
  type Supply,
  WRITEOFF_REASONS,
} from '../../domain/materials';
import type { MockReceipt } from './billingMock';
import type { FinanceData } from './managerReportsMock';
import { formatKop } from '../../domain/money';
import { clinicParts, formatDate } from '../../domain/time';
import type { Permission } from '../../domain/types';
import { ApiError, type BackofficeApi, type OrderInput, type Payable } from '../contract';
import * as bx from './backofficeFixtures';
import { DEMO_NOW, DEMO_TODAY } from './fixtures';

interface Ctx {
  require: (p: Permission) => void;
  can: (p: Permission) => boolean;
  audit: (action: string, details: string) => void;
  nextId: (prefix: string) => string;
  delay: <T>(v: T) => Promise<T>;
  who: () => string;
  receipts: () => MockReceipt[];
  /** Касса, где пробит чек. */
  registerOf: (r: MockReceipt) => { registerId: string; roomName: string };
  patientName: (id: string) => string | undefined;
  /** Работающие ассистенты и управляющие. */
  responsibles: () => { id: string; name: string }[];
}

/** Черновик хранит посчитанное вместе с учётным остатком на тот момент; строки замораживаются при окончании подсчёта. */
type InventoryDoc = Inventory & { counts: { materialId: string; countedQty: number; expectedQty: number }[] };

const invalid = (message: string) => new ApiError('VALIDATION', message);
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);
const isCount = (n: number) => Number.isInteger(n) && n > 0;

/** Расход материала за период в единицах расхода; стоимость — по цене партии. */
export interface StockUsage {
  name: string;
  category: string;
  unit: string;
  reason: string;
  qty: number;
  costKop: number;
}
/** Расхождение инвентаризации в отчёте стоит рядом с причинами списания. */
export const COUNT_DIFF = 'Инвентаризация';

export function createBackofficeMock({ require, can, audit, nextId, delay, who, receipts, registerOf, patientName, responsibles }: Ctx): BackofficeApi & { stockUsage: (from: string, to: string) => StockUsage[]; financeData: () => FinanceData } {
  const db = structuredClone({
    ops: bx.finOperations,
    materials: bx.materials,
    warehouses: bx.warehouses,
    suppliers: bx.suppliers,
    supplierEmails: bx.supplierEmails,
    batches: bx.batches,
    orders: bx.materialOrders,
    supplies: bx.supplies,
    moves: bx.stockMoves,
  });
  /** Зачёт предоплаты: какая часть какого платежа закрыла какую поставку. */
  let offsets: { opId: string; supplyId: string; amountKop: number }[] = [];
  let closedThrough: string | undefined;
  const inventories: InventoryDoc[] = structuredClone(bx.inventories);
  const receiptDocs: StockReceipt[] = [];
  const inventoryKeys = new Map<string, string>();
  /** Порядок складских документов: нельзя отменить то, что уже пересчитано инвентаризацией. */
  const journal: string[] = [...bx.stockJournal];
  const usedKeys = new Set<string>();
  const docNo = (prefix: string, list: { number: string }[]) => `${prefix}-${String(list.length + 1).padStart(4, '0')}`;

  /** Оплаты пациентов вносит касса; здесь они собраны по дням и счетам, чтобы сверять с Z-отчётом. */
  const patientOps = (): FinOperation[] => {
    const groups = new Map<string, { date: string; accountId: string; registerName: string; amountKop: number; advanceKop: number; count: number }>();
    for (const r of receipts()) {
      const { date } = clinicParts(r.createdAt);
      if (date < bx.FINANCE_START) continue;
      const register = registerOf(r);
      const byAccount = new Map<string, number>();
      for (const t of r.tenders) {
        const acc = t.method === 'cash' ? bx.tillOf(register.registerId) : 'acc-transit';
        byAccount.set(acc, (byAccount.get(acc) ?? 0) + (r.refund ? -1 : 1) * t.amountKop);
      }
      for (const [accountId, amountKop] of byAccount) {
        const key = `${date}-${register.registerId}-${accountId}`;
        const g = groups.get(key) ?? { date, accountId, registerName: register.roomName, amountKop: 0, advanceKop: 0, count: 0 };
        g.amountKop += amountKop;
        if (r.lines.some((l) => l.attribute === 'Аванс')) g.advanceKop += amountKop;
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
      advanceKop: g.advanceKop,
      registerName: g.registerName,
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
    const before = allOps();
    for (const id of new Set(accountIds)) {
      const day = firstNegativeDay(all, id, before);
      if (day) throw new ApiError('INSUFFICIENT_FUNDS', `Не хватает денег на счёте «${accountName(id)}»: на ${formatDate(day)} остаток стал бы отрицательным.`);
    }
  };

  const paidFor = (supplyId: string) => db.ops.filter((o) => o.supplyId === supplyId && !o.cancelled).reduce((n, o) => n + o.amountKop, 0);
  const offsetFor = (supplyId: string) => offsets.filter((o) => o.supplyId === supplyId).reduce((n, o) => n + o.amountKop, 0);
  const prepayments = () =>
    db.ops
      .filter((o) => o.kind === 'expense' && o.category === MATERIALS_CATEGORY && !o.supplyId && !o.cancelled && o.counterparty)
      .map((o) => ({ op: o, leftKop: o.amountKop - offsets.filter((x) => x.opId === o.id).reduce((n, x) => n + x.amountKop, 0) }))
      .filter((x) => x.leftKop > 0);
  const assertOpen = (date: string) => {
    if (closedThrough && date <= closedThrough) throw new ApiError('PERIOD_CLOSED', `Период закрыт по ${formatDate(closedThrough)}. Проведите исправление текущей датой или откройте период.`);
  };
  const assertNotCounted = (docId: string, warehouseIds: (string | undefined)[]) => {
    const later = inventories.find((i) => i.status === 'applied' && warehouseIds.includes(i.warehouseId) && journal.indexOf(i.id) > journal.indexOf(docId));
    if (later) throw new ApiError('ALREADY_COUNTED', `После этого документа склад пересчитан (${later.number}): отменить его нельзя.`);
  };
  const costOf = (materialId: string, qty: number, packPriceKop = 0) => Math.round((qty * packPriceKop) / material(materialId).packSize);
  const batchPrice = (id: string) => db.batches.find((b) => b.id === id)?.packPriceKop;
  /** Излишек относим к последней поставке этого материала на складе, даже если она уже закончилась. */
  const lastBatch = (warehouseId: string, materialId: string) => db.batches.filter((b) => b.warehouseId === warehouseId && b.materialId === materialId).at(-1);
  const diffCost = (warehouseId: string, materialId: string, diff: number) =>
    diff < 0
      ? -allocate(inStock(db.batches, warehouseId, materialId), -diff)!.reduce((n, x) => n + costOf(materialId, x.qty, x.batch.packPriceKop), 0)
      : costOf(materialId, diff, lastBatch(warehouseId, materialId)?.packPriceKop);
  /** Материалы склада, которые надо посчитать: всё, что числится, и всё, что уже посчитали. */
  const draftLines = (inv: InventoryDoc): CountLine[] => {
    const qty = (materialId: string) => sumQty(inStock(db.batches, inv.warehouseId, materialId));
    const lines = db.materials
      .filter((m) => qty(m.id) > 0 || inv.counts.some((c) => c.materialId === m.id))
      .map((m): CountLine => {
        const c = inv.counts.find((x) => x.materialId === m.id);
        return { materialId: m.id, countedQty: c?.countedQty, recount: Boolean(c && c.expectedQty !== qty(m.id)) };
      });
    // Учётный остаток открываем, когда посчитано всё: расхождения нужно увидеть до проведения.
    return allCounted(lines) ? lines.map((l) => ({ ...l, expectedQty: qty(l.materialId), diffKop: diffCost(inv.warehouseId, l.materialId, l.countedQty! - qty(l.materialId)) })) : lines;
  };
  const foundPrice = (f: FoundLine) => material(f.materialId).packPriceKop ?? 0;
  const canCost = <T extends { diffKop?: number }>({ diffKop, ...l }: T) => (can('materials.cost.view') ? { ...l, diffKop } : l);
  const inventoryView = ({ counts, ...inv }: InventoryDoc): Inventory => {
    const found: FoundLine[] = (receiptDocs.find((r) => r.id === inv.receiptId)?.lines.filter((l) => !l.batchId) ?? inv.found.map((f) => ({ ...f, packPriceKop: foundPrice(f) }))).map((f: FoundLine) => hideCost(f));
    return { ...inv, found, lines: (inv.status === 'draft' ? draftLines({ ...inv, counts }) : inv.lines).map(canCost) };
  };
  const inventoryDraft = (id: string) => {
    const inv = find(inventories, id, 'Инвентаризация');
    if (inv.status === 'applied') throw new ApiError('INVALID_STATUS', `${inv.number} уже проведена. Ошибку исправляет новая инвентаризация.`);
    if (inv.status === 'cancelled') throw new ApiError('INVALID_STATUS', `${inv.number} отменена.`);
    return inv;
  };

  const payables = (): Payable[] =>
    db.supplies
      .filter((s) => !s.cancelled)
      .map((s) => {
        const totalKop = linesTotal(s.lines) ?? 0;
        return { supplyId: s.id, supplier: s.supplier, invoiceNo: s.invoiceNo, date: s.date, totalKop, dueKop: totalKop - paidFor(s.id) - offsetFor(s.id), offsetKop: offsetFor(s.id), checked: Boolean(s.pricesCheckedAt) };
      });

  const find = <T extends { id: string }>(list: T[], id: string, what: string): T => {
    const x = list.find((i) => i.id === id);
    if (!x) throw new ApiError('NOT_FOUND', `${what}: запись не найдена.`);
    return x;
  };
  /** Поставщик без учёта регистра: «дентаснаб» и «ДентаСнаб» — один и тот же. */
  const supplierName = (name: string) => db.suppliers.find((s) => s.toLowerCase() === name.trim().toLowerCase()) ?? name.trim();
  const rememberSupplier = (name: string) => {
    if (!db.suppliers.includes(name)) db.suppliers.push(name);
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

  const assertPrice = (materialId: string, kop?: number) => {
    if (kop !== undefined && (!Number.isInteger(kop) || kop < 0)) throw invalid(`${material(materialId).name}: цена указана неверно.`);
  };
  /** Общие правила нового и исправленного заказа. */
  const assertOrder = ({ supplier, lines }: OrderInput) => {
    if (!supplier.trim()) throw invalid('Укажите поставщика.');
    assertNoRepeats(lines);
    if (lines.some((l) => !isCount(l.packs))) throw invalid('Количество упаковок: целое число больше нуля.');
    lines.forEach((l) => assertPrice(l.materialId, l.packPriceKop));
    if (new Set(lines.map((l) => kindOf(material(l.materialId)))).size > 1) throw invalid('Импланты и материалы заказывайте отдельно: это разные письма поставщикам.');
  };
  const assertRevision = (o: MaterialOrder, revision: number) => {
    if (o.revision !== revision) throw new ApiError('VERSION_CONFLICT', `${o.number} уже изменили. Закройте форму и откройте заказ заново.`);
  };
  /** Цены поставки попадают и в остатки, которые из неё пришли. */
  const setSupplyPrices = (s: Supply, prices: { lineId: string; packPriceKop: number }[]) => {
    if (s.cancelled) throw new ApiError('INVALID_STATUS', 'Поступление отменено.');
    if (paidFor(s.id) > 0) throw new ApiError('ALREADY_PAID', 'Поставка уже оплачена: сначала отмените оплату в «Финансах».');
    const next = s.lines.map((l) => {
      const p = prices.find((x) => x.lineId === l.id)?.packPriceKop;
      if (p === undefined || !isCount(p)) throw invalid(`${material(l.materialId).name}: укажите цену упаковки.`);
      return { ...l, packPriceKop: p };
    });
    s.lines = next;
    for (const l of next) for (const b of db.batches) if (b.supplyLineId === l.id) b.packPriceKop = l.packPriceKop;
    return next;
  };

  return {
    /** Внутренний источник для отчётов: права проверяет отчёт. */
    stockUsage(from, to) {
      const row = (materialId: string, reason: string, qty: number, packPriceKop = 0): StockUsage => {
        const m = material(materialId);
        return { name: m.name, category: m.category, unit: m.unit, reason, qty, costKop: (qty * packPriceKop) / m.packSize };
      };
      const inPeriod = (d: { date: string }) => d.date >= from && d.date <= to;
      return [
        ...db.moves
          .filter((m) => m.kind === 'writeoff' && !m.cancelled && inPeriod(m))
          .flatMap((m) => m.lines.flatMap((l) => l.lots.map((x) => row(l.materialId, m.inventoryId ? COUNT_DIFF : m.reason!, x.qty, db.batches.find((b) => b.id === x.batchId)?.packPriceKop)))),
        // Расхождения берём из документов инвентаризации, а не из неё самой: иначе они посчитаются дважды.
        ...receiptDocs.filter(inPeriod).flatMap((r) => r.lines.map((l) => row(l.materialId, COUNT_DIFF, -l.qty, l.packPriceKop))),
      ];
    },

    /** Внутренний источник для финансового отчёта: права проверяет отчёт. */
    financeData: () => ({ startDate: bx.FINANCE_START, accounts: bx.accounts, operations: allOps() }),

    async finance() {
      require('finance.manage');
      const operations = allOps();
      return delay(
        structuredClone({
          startDate: bx.FINANCE_START,
          accounts: bx.accounts.map((a) => ({ ...a, balanceKop: balanceOf(operations, a.id) })),
          operations: operations.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)),
          payables: payables(),
          prepayments: db.suppliers
            .map((supplier) => ({ supplier, leftKop: prepayments().filter((x) => x.op.counterparty === supplier).reduce((n, x) => n + x.leftKop, 0) }))
            .filter((x) => x.leftKop > 0),
          suppliers: db.suppliers,
          closedThrough,
        }),
      );
    },

    async createFinOperation(input) {
      require('finance.manage');
      if (usedKeys.has(input.idempotencyKey)) return delay(undefined);
      assertDate(input.date);
      if (input.date < bx.FINANCE_START) throw invalid(`Учёт ведётся с ${formatDate(bx.FINANCE_START)}: более ранняя дата недоступна.`);
      assertOpen(input.date);
      if (!isCount(input.amountKop)) throw invalid('Укажите сумму больше нуля.');
      find(bx.accounts, input.accountId, 'Счёт');
      const op: FinOperation = {
        date: input.date,
        accountId: input.accountId,
        createdBy: who(),
        createdAt: DEMO_NOW,
        id: nextId('fo'),
        number: docNo('Ф', db.ops),
        kind: input.kind,
        amountKop: input.amountKop,
        counterparty: input.counterparty?.trim() || undefined,
        comment: input.comment?.trim() || undefined,
      };

      if (input.kind === 'transfer') {
        if (!input.toAccountId) throw invalid('Укажите, на какой счёт перемещаете.');
        find(bx.accounts, input.toAccountId, 'Счёт');
        if (input.toAccountId === input.accountId) throw invalid('Счета должны быть разными.');
        op.toAccountId = input.toAccountId;
      } else {
        const allowed = input.kind === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
        if (!input.category || !allowed.includes(input.category)) throw invalid('Выберите статью.');
        op.category = input.category;
        if (input.patientId) {
          const name = patientName(input.patientId);
          if (input.kind !== 'income' || !name) throw invalid('Пациента указывают только в поступлении. Выберите его из списка.');
          op.patientId = input.patientId;
          op.counterparty = name;
        }
        if (input.category === 'Прочее' && !op.comment) throw invalid('Для статьи «Прочее» напишите комментарий.');
        if (input.supplyId) {
          if (input.kind !== 'expense' || input.category !== MATERIALS_CATEGORY) throw invalid('Поставку можно оплатить только статьёй «Материалы».');
          const p = payables().find((x) => x.supplyId === input.supplyId);
          if (!p || p.dueKop <= 0) throw new ApiError('ALREADY_PAID', 'Эта поставка уже оплачена или отменена.');
          if (!p.checked) throw new ApiError('PRICES_NOT_CHECKED', 'Сначала сверьте цены поставки с накладной в разделе «Материалы».');
          if (input.amountKop > p.dueKop) throw new ApiError('OVERPAY', `По накладной № ${p.invoiceNo} осталось оплатить ${formatKop(p.dueKop)}.`);
          if (input.date < p.date) throw invalid('Оплата не может быть раньше поставки. Предоплату проведите без привязки к поставке.');
          op.supplyId = input.supplyId;
          op.counterparty = p.supplier;
        } else if (input.kind === 'expense' && input.category === MATERIALS_CATEGORY && !op.counterparty) {
          throw invalid('Укажите, какому поставщику предоплата: иначе её нельзя будет зачесть.');
        }
        if (input.category === MATERIALS_CATEGORY) op.counterparty = supplierName(op.counterparty!);
      }
      const next = [...db.ops, op];
      assertNoNegative(next, [op.accountId]);
      db.ops = next;
      if (op.category === MATERIALS_CATEGORY) rememberSupplier(op.counterparty!);
      usedKeys.add(input.idempotencyKey);
      audit('finance.created', `${op.number}, ${op.kind}, ${formatKop(op.amountKop)}`);
      return delay(undefined);
    },

    async cancelFinOperation(id, reason) {
      require('finance.manage');
      if (id.startsWith('auto-')) throw new ApiError('AUTO_OPERATION', 'Оплаты пациентов меняются только через кассу: возвратом или чеком коррекции.');
      const op = find(db.ops, id, 'Операция');
      if (op.cancelled) throw new ApiError('INVALID_STATUS', 'Операция уже отменена.');
      if (!reason.trim()) throw invalid('Укажите причину отмены.');
      assertOpen(op.date);
      const mark = { at: DEMO_NOW, by: who(), reason: reason.trim() };
      const next = db.ops.map((o) => (o.id === id ? { ...o, cancelled: mark } : o));
      assertNoNegative(next, [op.accountId, op.toAccountId ?? op.accountId]);
      db.ops = next;
      // Отменённая предоплата больше ничего не закрывает: поставка снова ждёт оплаты.
      offsets = offsets.filter((o) => o.opId !== id);
      audit('finance.cancelled', `${op.number}: ${mark.reason}`);
      return delay(undefined);
    },

    async offsetPrepayment(supplyId) {
      require('finance.manage');
      const p = find(payables().map((x) => ({ ...x, id: x.supplyId })), supplyId, 'Поставка');
      if (!p.checked) throw new ApiError('PRICES_NOT_CHECKED', 'Сначала сверьте цены поставки с накладной в разделе «Материалы».');
      let due = p.dueKop;
      const added: typeof offsets = [];
      for (const { op, leftKop } of prepayments().filter((x) => x.op.counterparty === p.supplier)) {
        const amountKop = Math.min(due, leftKop);
        if (amountKop > 0) added.push({ opId: op.id, supplyId, amountKop });
        due -= amountKop;
      }
      if (added.length === 0) throw new ApiError('INVALID_STATUS', 'Зачитывать нечего: поставка оплачена или предоплаты этому поставщику нет.');
      offsets.push(...added);
      audit('finance.prepayment_offset', `накладная ${p.invoiceNo}, ${formatKop(p.dueKop - due)}`);
      return delay(undefined);
    },

    async closePeriod(through) {
      require('finance.manage');
      if (!isDate(through) || through < bx.FINANCE_START) throw invalid('Укажите дату закрытия.');
      if (through >= DEMO_TODAY) throw invalid('Закрыть можно только прошедшие дни.');
      if (closedThrough && through <= closedThrough) throw invalid(`Период уже закрыт по ${formatDate(closedThrough)}.`);
      closedThrough = through;
      audit('finance.period_closed', through);
      return delay(undefined);
    },

    async reopenPeriod(reason) {
      require('finance.manage');
      if (!closedThrough) throw new ApiError('INVALID_STATUS', 'Закрытого периода нет.');
      if (!reason.trim()) throw invalid('Укажите, зачем открываете период.');
      audit('finance.period_reopened', `${closedThrough}: ${reason.trim()}`);
      closedThrough = undefined;
      return delay(undefined);
    },

    async materials() {
      require('materials.manage');
      return delay(
        structuredClone({
          materials: db.materials.map(hideCost),
          warehouses: db.warehouses,
          suppliers: db.suppliers,
          supplierEmails: db.supplierEmails,
          batches: db.batches.filter((b) => b.qty > 0).map(hideCost),
          orders: db.orders.map((o) => ({ ...o, lines: o.lines.map(hideCost) })).reverse(),
          supplies: db.supplies.map((s) => ({ ...s, lines: s.lines.map(hideCost) })).reverse(),
          moves: db.moves
            .map((m) => ({ ...m, lines: m.lines.map((l) => (can('materials.cost.view') ? { ...l, costKop: l.lots.reduce((n, x) => n + costOf(l.materialId, x.qty, batchPrice(x.batchId)), 0) } : l)) }))
            .reverse(),
          inventories: inventories.map(inventoryView).reverse(),
          receipts: receiptDocs.map((r) => ({ ...r, lines: r.lines.map(hideCost) })).reverse(),
          responsibles: responsibles(),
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
      if (input.packPriceKop !== undefined && (!Number.isInteger(input.packPriceKop) || input.packPriceKop < 0)) throw invalid('Цена указана неверно.');
      db.materials.push({ ...input, specs: input.specs?.trim() || undefined, name, category: input.category.trim(), unit: input.unit.trim(), packUnit: input.packUnit.trim(), id: nextId('m'), packPriceKop: input.packPriceKop ?? 0 });
      audit('material.created', name);
      return delay(undefined);
    },

    async updateMaterial(id, patch) {
      require('materials.manage');
      const m = material(id);
      const name = patch.name.trim();
      if (!name || !patch.category.trim()) throw invalid('Заполните название и группу.');
      if (!Number.isInteger(patch.minQty) || patch.minQty < 0) throw invalid('Минимальный остаток: целое число от нуля.');
      if (db.materials.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) throw new ApiError('DUPLICATE', 'Такой материал уже есть в справочнике.');
      // Единицу и размер упаковки менять нельзя: по ним уже посчитаны остатки и цены.
      assertPrice(id, patch.packPriceKop);
      const was = m.packPriceKop;
      Object.assign(m, { name, category: patch.category.trim(), minQty: patch.minQty, medicine: patch.medicine, implant: patch.implant, specs: patch.specs?.trim() || undefined, packPriceKop: patch.packPriceKop ?? was });
      // Цену теперь меняет и ассистент: в журнале видно, какой она была.
      audit('material.updated', m.packPriceKop === was ? name : `${name}, цена ${formatKop(was ?? 0)} → ${formatKop(m.packPriceKop ?? 0)}`);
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

    // Согласования нет (решение 30.12): заказ сразу ждёт поставку. Кто создал, менял и отправлял, остаётся в журнале.
    async createOrder({ idempotencyKey, ...input }) {
      require('materials.manage');
      if (usedKeys.has(idempotencyKey)) return delay(undefined);
      assertOrder(input);
      const order: MaterialOrder = {
        id: nextId('mo'),
        number: docNo('З', db.orders),
        supplier: supplierName(input.supplier),
        status: 'approved',
        revision: 1,
        lines: input.lines.map((l) => ({ materialId: l.materialId, packs: l.packs, receivedPacks: 0, packPriceKop: l.packPriceKop ?? material(l.materialId).packPriceKop ?? 0 })),
        comment: input.comment?.trim() || undefined,
        createdAt: DEMO_NOW,
        createdBy: who(),
      };
      db.orders.push(order);
      usedKeys.add(idempotencyKey);
      rememberSupplier(order.supplier);
      audit('order.created', order.number);
      return delay(undefined);
    },

    async updateOrder(id, input, revision) {
      require('materials.manage');
      const o = find(db.orders, id, 'Заказ');
      if (!isOpenOrder(o)) throw new ApiError('INVALID_STATUS', 'Этот заказ уже закрыт, изменить его нельзя.');
      assertRevision(o, revision);
      assertOrder(input);
      const supplier = supplierName(input.supplier);
      // По заказу уже есть накладная: сменить поставщика или убрать принятое значит разойтись с ней.
      if (o.status === 'partial' && supplier !== o.supplier) throw invalid('Часть заказа уже получена: поставщика изменить нельзя.');
      for (const l of o.lines.filter((x) => x.receivedPacks > 0)) {
        const next = input.lines.find((x) => x.materialId === l.materialId);
        if (!next || next.packs < l.receivedPacks) throw invalid(`${material(l.materialId).name}: уже получено ${l.receivedPacks} уп., меньше указать нельзя.`);
      }
      o.lines = input.lines.map((l) => {
        const was = o.lines.find((x) => x.materialId === l.materialId);
        return { materialId: l.materialId, packs: l.packs, receivedPacks: was?.receivedPacks ?? 0, packPriceKop: l.packPriceKop ?? was?.packPriceKop ?? material(l.materialId).packPriceKop ?? 0 };
      });
      o.supplier = supplier;
      o.comment = input.comment?.trim() || undefined;
      if (o.lines.every((l) => l.receivedPacks >= l.packs)) o.status = 'received';
      o.revision = revision + 1;
      rememberSupplier(supplier);
      audit('order.updated', `${o.number}, версия ${o.revision}, ${formatKop(linesTotal(o.lines) ?? 0)}`);
      return delay(undefined);
    },

    async sendOrder(id, rawTo, revision) {
      require('materials.manage');
      const o = find(db.orders, id, 'Заказ');
      if (!isOpenOrder(o)) throw new ApiError('INVALID_STATUS', 'Этот заказ уже закрыт, отправлять нечего.');
      // Письмо должно совпасть с тем, что сотрудник видел перед отправкой.
      assertRevision(o, revision);
      const to = rawTo.trim();
      if (!isEmail(to)) throw invalid('Проверьте адрес почты поставщика.');
      const { subject } = orderLetter(o, db.materials);
      o.sent = { at: DEMO_NOW, by: who(), to, revision };
      db.supplierEmails[o.supplier] = to;
      audit('order.sent', `${subject}, ${to}`);
      return delay(undefined);
    },

    async cancelOrder(id, reason) {
      require('materials.manage');
      const o = find(db.orders, id, 'Заказ');
      if (!isOpenOrder(o)) throw new ApiError('INVALID_STATUS', 'Этот заказ уже закрыт.');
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
      if (order && !isOpenOrder(order)) throw new ApiError('INVALID_STATUS', 'По этому заказу принимать нельзя: он уже закрыт.');
      assertDate(input.date);
      find(db.warehouses, input.warehouseId, 'Склад');
      const supplier = order?.supplier ?? supplierName(input.supplier);
      const invoiceNo = input.invoiceNo.trim();
      if (!supplier) throw invalid('Укажите поставщика.');
      if (!invoiceNo) throw invalid('Укажите номер накладной.');
      // Поставщики начинают нумерацию накладных заново каждый год.
      if (db.supplies.some((s) => !s.cancelled && s.supplier === supplier && s.invoiceNo.toLowerCase() === invoiceNo.toLowerCase() && s.date.slice(0, 4) === input.date.slice(0, 4))) throw new ApiError('DUPLICATE', `Накладная № ${invoiceNo} этого поставщика уже принята.`);
      assertNoRepeats(input.lines);
      const got = new Map<string, number>();
      for (const l of input.lines) {
        const m = material(l.materialId);
        if (!isCount(l.packs)) throw invalid(`${m.name}: укажите целое число упаковок.`);
        assertPrice(m.id, l.packPriceKop);
        got.set(m.id, l.packs);
      }
      if (order) {
        for (const [id, packs] of got) {
          const line = order.lines.find((l) => l.materialId === id);
          const left = line ? line.packs - line.receivedPacks : 0;
          if (packs > left) throw new ApiError('OVER_ORDER', `${material(id).name}: по заказу осталось принять ${left} уп. Лишнее верните, добавьте в заказ или примите отдельно без заказа.`);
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
          specs: l.specs?.trim() || undefined,
          packPriceKop: l.packPriceKop || order?.lines.find((x) => x.materialId === l.materialId)?.packPriceKop || (material(l.materialId).packPriceKop ?? 0),
        })),
        createdBy: who(),
        createdAt: DEMO_NOW,
      };
      for (const l of supply.lines) {
        // Характеристики карточки — образец для следующих заказов. Уже заполненные приёмка не меняет.
        material(l.materialId).specs ??= l.specs;
        db.batches.push({ id: nextId('b'), materialId: l.materialId, warehouseId: supply.warehouseId, qty: l.packs * material(l.materialId).packSize, packPriceKop: l.packPriceKop, supplyLineId: l.id });
      }
      if (order) {
        for (const l of order.lines) l.receivedPacks += got.get(l.materialId) ?? 0;
        order.status = order.lines.every((l) => l.receivedPacks >= l.packs) ? 'received' : 'partial';
      }
      db.supplies.push(supply);
      journal.push(supply.id);
      rememberSupplier(supplier);
      audit('supply.created', `${supply.number}, накладная ${invoiceNo}`);
      return delay(undefined);
    },

    async saveSupplyPrices(id, prices) {
      require('materials.cost.view');
      const s = find(db.supplies, id, 'Поступление');
      if (s.pricesCheckedAt) throw new ApiError('INVALID_STATUS', 'Управляющая уже сверила цены с накладной. Изменить их может только она.');
      setSupplyPrices(s, prices);
      audit('supply.prices_saved', `${s.number}, ${formatKop(linesTotal(s.lines) ?? 0)}`);
      return delay(undefined);
    },

    /** После сверки поставку можно оплатить, поэтому право финансовое. */
    async checkSupplyPrices(id, prices) {
      require('finance.manage');
      const s = find(db.supplies, id, 'Поступление');
      const next = setSupplyPrices(s, prices);
      // Сумма поставки меняется: зачёт предоплаты делается заново.
      offsets = offsets.filter((o) => o.supplyId !== id);
      s.pricesCheckedAt = DEMO_NOW;
      for (const l of next) {
        // В справочнике остаётся цена последней поставки, даже если сверяют более раннюю.
        const newer = db.supplies.some((x) => x.id !== id && !x.cancelled && x.pricesCheckedAt && (x.date > s.date || (x.date === s.date && journal.indexOf(x.id) > journal.indexOf(id))) && x.lines.some((y) => y.materialId === l.materialId));
        if (!newer) material(l.materialId).packPriceKop = l.packPriceKop;
      }
      audit('supply.prices_checked', s.number);
      return delay(undefined);
    },

    async cancelSupply(id, reason) {
      require('finance.manage');
      const s = find(db.supplies, id, 'Поступление');
      if (s.cancelled) throw new ApiError('INVALID_STATUS', 'Поступление уже отменено.');
      if (!reason.trim()) throw invalid('Укажите причину отмены.');
      if (paidFor(id) > 0) throw new ApiError('ALREADY_PAID', 'Поставка оплачена: сначала отмените оплату в «Финансах».');
      assertNotCounted(id, [s.warehouseId]);
      const own: Batch[] = [];
      for (const l of s.lines) {
        const b = db.batches.find((x) => x.supplyLineId === l.id && x.warehouseId === s.warehouseId);
        if (!b || b.qty !== l.packs * material(l.materialId).packSize) throw new ApiError('ALREADY_USED', `${material(l.materialId).name}: товар уже перемещали или списывали, отменить поступление нельзя.`);
        own.push(b);
      }
      db.batches = db.batches.filter((b) => !own.includes(b));
      offsets = offsets.filter((o) => o.supplyId !== id);
      const order = db.orders.find((o) => o.id === s.orderId);
      if (order) {
        for (const l of s.lines) order.lines.find((x) => x.materialId === l.materialId)!.receivedPacks -= l.packs;
        order.status = order.lines.some((l) => l.receivedPacks > 0) ? 'partial' : 'approved';
        order.reason = undefined;
      }
      s.cancelled = { at: DEMO_NOW, by: who(), reason: reason.trim() };
      audit('supply.cancelled', `${s.number}: ${s.cancelled.reason}`);
      return delay(undefined);
    },

    async createStockMove({ kind, fromId, toId, reason, lines, idempotencyKey }) {
      require('materials.manage');
      if (usedKeys.has(idempotencyKey)) return delay(undefined);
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
        const picked = allocate(inStock(db.batches, fromId, m.id), l.qty);
        if (!picked) throw new ApiError('INSUFFICIENT_STOCK', `${m.name}: на складе «${from.name}» нет столько товара.`);
        return { m, qty: l.qty, picked };
      });
      const moved: MoveLine[] = [];
      for (const { m, qty: total, picked } of plan) {
        const lots: MoveLine['lots'] = [];
        moved.push({ materialId: m.id, qty: total, lots });
        for (const { batch, qty } of picked) {
          batch.qty -= qty;
          const lot: MoveLine['lots'][number] = { batchId: batch.id, qty };
          lots.push(lot);
          if (kind !== 'transfer') continue;
          const same = db.batches.find((b) => b.warehouseId === toId && b.supplyLineId === batch.supplyLineId && b.receiptLineId === batch.receiptLineId && b.materialId === batch.materialId);
          const target = same ?? { ...batch, id: nextId('b'), warehouseId: toId!, qty: 0 };
          target.qty += qty;
          if (!same) db.batches.push(target);
          lot.toBatchId = target.id;
        }
      }
      const move: StockMove = { id: nextId('mv'), number: docNo('М', db.moves), kind, date: DEMO_TODAY, fromId, toId: kind === 'transfer' ? toId : undefined, reason: kind === 'writeoff' ? reason : undefined, lines: moved, createdBy: who(), createdAt: DEMO_NOW };
      db.moves.push(move);
      usedKeys.add(idempotencyKey);
      journal.push(move.id);
      audit(`stock.${kind}`, move.number);
      return delay(undefined);
    },

    async cancelStockMove(id, reason) {
      require('materials.manage');
      const m = find(db.moves, id, 'Документ');
      if (m.cancelled) throw new ApiError('INVALID_STATUS', 'Документ уже отменён.');
      if (m.inventoryId) throw new ApiError('ALREADY_COUNTED', `Списание создано инвентаризацией ${find(inventories, m.inventoryId, 'Инвентаризация').number}, отдельно его не отменяют. Ошибку исправляет новая инвентаризация.`);
      // Ассистент исправляет свою свежую ошибку, остальное — управляющая: иначе недостачу можно спрятать задним числом.
      if (!can('finance.manage') && (m.createdBy !== who() || m.date !== DEMO_TODAY)) throw new ApiError('PERMISSION_DENIED', 'Ассистент отменяет только свои документы за сегодня. Остальные отменяет управляющая.');
      if (!reason.trim()) throw invalid('Укажите причину отмены.');
      assertNotCounted(id, [m.fromId, m.toId]);
      const lots = m.lines.flatMap((l) => l.lots.map((x) => ({ ...x, name: material(l.materialId).name })));
      const steps = lots.map((x) => {
        const source = db.batches.find((b) => b.id === x.batchId);
        const target = x.toBatchId ? db.batches.find((b) => b.id === x.toBatchId) : undefined;
        if (!source || (x.toBatchId && (!target || target.qty < x.qty))) throw new ApiError('ALREADY_USED', `${x.name}: перемещённый товар уже израсходован, отменить нельзя.`);
        return { source, target, qty: x.qty };
      });
      for (const { source, target, qty } of steps) {
        source.qty += qty;
        if (target) target.qty -= qty;
      }
      m.cancelled = { at: DEMO_NOW, by: who(), reason: reason.trim() };
      audit('stock.cancelled', `${m.number}: ${m.cancelled.reason}`);
      return delay(undefined);
    },

    async createInventory({ warehouseId, responsibleId, comment, idempotencyKey }) {
      require('materials.manage');
      const done = inventoryKeys.get(idempotencyKey);
      if (done) return delay({ id: done });
      const w = find(db.warehouses, warehouseId, 'Склад');
      const responsible = responsibles().find((r) => r.id === responsibleId);
      if (!responsible) throw invalid('Выберите ответственного.');
      const open = inventories.find((i) => i.warehouseId === warehouseId && i.status === 'draft');
      if (open) throw new ApiError('INVALID_STATUS', `По складу «${w.name}» уже открыта ${open.number}: проведите или отмените её.`);
      const inv: InventoryDoc = {
        id: nextId('inv'),
        number: docNo('И', inventories),
        date: DEMO_TODAY,
        warehouseId,
        status: 'draft',
        responsible: responsible.name,
        comment: comment?.trim() || undefined,
        lines: [],
        found: [],
        counts: [],
        createdBy: who(),
        createdAt: DEMO_NOW,
      };
      inventories.push(inv);
      inventoryKeys.set(idempotencyKey, inv.id);
      audit('inventory.created', `${inv.number}, склад «${w.name}»`);
      return delay({ id: inv.id });
    },

    async saveInventoryCounts(id, counts) {
      require('materials.manage');
      const inv = inventoryDraft(id);
      const lines = draftLines(inv);
      for (const c of counts) {
        if (!lines.some((x) => x.materialId === c.materialId)) throw new ApiError('NOT_FOUND', 'Этого материала на складе уже нет.');
        if (c.countedQty !== null && (!Number.isInteger(c.countedQty) || c.countedQty < 0)) throw invalid(`${material(c.materialId).name}: целое число от нуля.`);
      }
      // Учётный остаток запоминаем на момент подсчёта: по нему видно, что материал потом двигали.
      for (const { materialId, countedQty } of counts) {
        inv.counts = inv.counts.filter((x) => x.materialId !== materialId);
        if (countedQty !== null) inv.counts.push({ materialId, countedQty, expectedQty: sumQty(inStock(db.batches, inv.warehouseId, materialId)) });
      }
      return delay(undefined);
    },

    async addFoundBatch(id, input) {
      require('materials.manage');
      if (usedKeys.has(input.idempotencyKey)) return delay(undefined);
      const inv = inventoryDraft(id);
      const m = material(input.materialId);
      const f: FoundLine = { id: nextId('fd'), materialId: m.id, qty: input.qty };
      if (!isCount(f.qty)) throw invalid(`${m.name}: укажите целое количество больше нуля.`);
      if (draftLines(inv).some((l) => l.materialId === m.id)) throw new ApiError('DUPLICATE', `${m.name}: уже есть в списке подсчёта. Впишите количество в его строку.`);
      if (inv.found.some((x) => x.materialId === m.id)) throw new ApiError('DUPLICATE', `${m.name}: уже добавлен в найденное.`);
      inv.found.push(f);
      usedKeys.add(input.idempotencyKey);
      audit('inventory.found_added', `${inv.number}: ${m.name}, ${f.qty} ${m.unit}`);
      return delay(undefined);
    },

    async removeFoundBatch(id, foundId) {
      require('materials.manage');
      const inv = inventoryDraft(id);
      const f = find(inv.found, foundId, 'Найденный материал');
      inv.found = inv.found.filter((x) => x !== f);
      const m = material(f.materialId);
      audit('inventory.found_removed', `${inv.number}: ${m.name}, ${f.qty} ${m.unit}`);
      return delay(undefined);
    },

    async checkReceiptPrices(id, prices) {
      require('finance.manage');
      const r = find(receiptDocs, id, 'Оприходование');
      r.lines = r.lines.map((l) => {
        const p = prices.find((x) => x.lineId === l.id)?.packPriceKop;
        if (l.batchId) return l;
        if (p === undefined || !isCount(p)) throw invalid(`${material(l.materialId).name}: укажите цену упаковки.`);
        return { ...l, packPriceKop: p };
      });
      r.pricesCheckedAt = DEMO_NOW;
      // Справочник не трогаем: там цена последней поставки, а это оценка находки.
      for (const l of r.lines) for (const b of db.batches) if (b.receiptLineId === l.id) b.packPriceKop = l.packPriceKop;
      audit('stock_receipt.prices_checked', r.number);
      return delay(undefined);
    },

    async applyInventory(id, shortageCause) {
      require('materials.manage');
      const inv = inventoryDraft(id);
      const lines = draftLines(inv);
      const moved = lines.filter((l) => l.recount);
      if (moved.length > 0) {
        const names = [...new Set(moved.map((l) => material(l.materialId).name))].join(', ');
        throw new ApiError('STOCK_CHANGED', `После подсчёта остатки изменились: ${names}. Посчитайте эти материалы заново.`);
      }
      const left = lines.filter((l) => !isCounted(l));
      if (left.length > 0) throw invalid(`Не посчитано материалов: ${left.length}. Первый: ${material(left[0].materialId).name}. Если его нет, поставьте 0.`);
      if (lines.length + inv.found.length === 0) throw invalid('Документ пуст: на складе ничего не числится и ничего не найдено.');
      // Пока считали, материал могли переместить сюда документом: тогда она уже не находка.
      const known = inv.found.find((f) => lines.some((l) => l.materialId === f.materialId));
      if (known) throw new ApiError('STOCK_CHANGED', `${material(known.materialId).name}: найденный материал теперь числится на складе. Удалите его из найденного и проверьте количество в списке.`);
      const diffs = lines.map((l) => ({ l, diff: l.countedQty! - l.expectedQty! }));
      const short = diffs.filter((x) => x.diff < 0);
      const over = diffs.filter((x) => x.diff > 0);
      if (short.length > 0 && !SHORTAGE_CAUSES.includes(shortageCause ?? '')) throw invalid('Есть недостача: выберите, чем она объясняется.');
      inv.lines = lines.map(({ recount: _, ...l }) => l);
      inv.status = 'applied';
      inv.applied = { at: DEMO_NOW, by: who() };
      journal.push(inv.id);
      // Остатки меняют только эти два документа: сама инвентаризация их не трогает, поэтому недостача не спишется дважды.
      if (short.length > 0) {
        const written = short.map(({ l, diff }): MoveLine => ({
          materialId: l.materialId,
          qty: -diff,
          lots: allocate(inStock(db.batches, inv.warehouseId, l.materialId), -diff)!.map(({ batch, qty }) => {
            batch.qty -= qty;
            return { batchId: batch.id, qty };
          }),
        }));
        const writeoff: StockMove = {
          id: nextId('mv'),
          number: docNo('М', db.moves),
          kind: 'writeoff',
          date: DEMO_TODAY,
          fromId: inv.warehouseId,
          reason: WRITEOFF_SHORTAGE,
          cause: shortageCause,
          inventoryId: inv.id,
          lines: written,
          createdBy: who(),
          createdAt: DEMO_NOW,
        };
        db.moves.push(writeoff);
        journal.push(writeoff.id);
        inv.writeoffId = writeoff.id;
        audit('stock.writeoff', `${writeoff.number} по ${inv.number}: ${shortageCause}`);
      }
      if (over.length + inv.found.length > 0) {
        const surplus = over.map(({ l, diff }): ReceiptLine => {
          const batch = lastBatch(inv.warehouseId, l.materialId)!;
          batch.qty += diff;
          return { id: nextId('rl'), batchId: batch.id, materialId: l.materialId, qty: diff, packPriceKop: batch.packPriceKop };
        });
        const receipt: StockReceipt = {
          id: nextId('rc'),
          number: docNo('ОП', receiptDocs),
          date: DEMO_TODAY,
          warehouseId: inv.warehouseId,
          inventoryId: inv.id,
          lines: [...surplus, ...inv.found.map((f) => ({ ...f, packPriceKop: foundPrice(f) }))],
          createdBy: who(),
          createdAt: DEMO_NOW,
          // У излишка цена уже есть: проверять нечего.
          ...(inv.found.length === 0 && { pricesCheckedAt: DEMO_NOW }),
        };
        for (const { id: receiptLineId, ...l } of receipt.lines.filter((x) => !x.batchId)) db.batches.push({ ...l, id: nextId('b'), warehouseId: inv.warehouseId, receiptLineId });
        receiptDocs.push(receipt);
        journal.push(receipt.id);
        inv.receiptId = receipt.id;
        audit('stock_receipt.created', `${receipt.number} по ${inv.number}`);
      }
      audit('inventory.applied', inv.number);
      return delay(undefined);
    },

    async cancelInventory(id, reason) {
      require('materials.manage');
      const inv = inventoryDraft(id);
      if (!reason.trim()) throw invalid('Укажите причину отмены.');
      inv.lines = draftLines(inv).map(({ recount: _, ...l }) => l);
      inv.status = 'cancelled';
      inv.cancelled = { at: DEMO_NOW, by: who(), reason: reason.trim() };
      audit('inventory.cancelled', `${inv.number}: ${inv.cancelled.reason}`);
      return delay(undefined);
    },
  };
}
