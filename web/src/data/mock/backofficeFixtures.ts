/** Демо-данные финансов и материалов. Поставщики, цены и остатки вымышлены. */
import { FEE_CATEGORY, MATERIALS_CATEGORY, type FinAccount, type FinOperation } from '../../domain/finance';
import type { Batch, Inventory, Material, MaterialOrder, StockMove, Supply, SupplyLine, Warehouse } from '../../domain/materials';
import { clinicIso } from '../../domain/time';
import { rooms } from './fixtures';
import { allReceipts } from './history';

const rub = (n: number) => n * 100;
const at = (date: string, h: number, m = 0) => clinicIso(date, h * 60 + m);
const MANAGER = 'Управляющий';
const ASSISTANT = 'Ассистент (с Орловой Т. А.)';

export const FINANCE_START = '2027-02-01';

/** Наличные сверяют с Z-отчётом, поэтому у кассы каждого кабинета свой счёт. Первая — та, что стояла до разделения. */
export const tillOf = (roomId: string) => (roomId === rooms[0]!.id ? 'acc-till' : `acc-till-${roomId}`);
export const accounts: FinAccount[] = [
  ...rooms.map((r): FinAccount => ({ id: tillOf(r.id), name: `Касса: ${r.name}`, kind: 'till' })),
  { id: 'acc-safe', name: 'Сейф', kind: 'cash' },
  { id: 'acc-transit', name: 'Карты и СБП в пути', kind: 'transit' },
  { id: 'acc-bank', name: 'Расчётный счёт', kind: 'bank' },
];

const op = (n: number, kind: FinOperation['kind'], date: string, accountId: string, amount: number, rest: Partial<FinOperation> = {}): FinOperation => ({
  id: `fo-${n}`,
  number: `Ф-${String(n).padStart(4, '0')}`,
  kind,
  date,
  accountId,
  amountKop: rub(amount),
  createdBy: MANAGER,
  createdAt: at(date, 18, n),
  ...rest,
});

/** Карты и СБП за 01.02–05.02 уже зачислены банком за вычетом 2 % комиссии. */
const cardsRub =
  allReceipts
    .filter((r) => r.createdAt >= FINANCE_START && r.createdAt < '2027-02-06')
    .flatMap((r) => r.tenders)
    .filter((t) => t.method !== 'cash')
    .reduce((n, t) => n + t.amountKop, 0) / 100;
const feeRub = Math.round(cardsRub * 0.02);

export const finOperations: FinOperation[] = [
  op(1, 'income', '2027-02-01', 'acc-bank', 1500000, { category: 'Взнос собственника', comment: 'Оборотные средства на открытие' }),
  op(2, 'expense', '2027-02-01', 'acc-bank', 280000, { category: 'Аренда и коммунальные', counterparty: 'Арендодатель', comment: 'Аренда за февраль' }),
  op(3, 'transfer', '2027-02-02', 'acc-bank', 60000, { toAccountId: 'acc-safe', comment: 'Наличные на хозрасходы и размен' }),
  op(4, 'transfer', '2027-02-04', 'acc-safe', 10000, { toAccountId: 'acc-till', comment: 'Размен' }),
  op(5, 'expense', '2027-02-04', 'acc-bank', 60900, { category: MATERIALS_CATEGORY, counterparty: 'ДентаСнаб (демо)', supplyId: 'sp-1' }),
  op(6, 'expense', '2027-02-05', 'acc-safe', 4300, { category: 'Прочее', counterparty: 'Хозтовары', comment: 'Бытовая химия' }),
  op(7, 'transfer', '2027-02-06', 'acc-transit', cardsRub - feeRub, { toAccountId: 'acc-bank', comment: 'Зачисление эквайринга за 01.02–05.02' }),
  op(8, 'expense', '2027-02-06', 'acc-transit', feeRub, { category: FEE_CATEGORY, transferId: 'fo-7' }),
  op(9, 'expense', '2027-02-02', 'acc-bank', 3000, { category: MATERIALS_CATEGORY, counterparty: 'МедРасходник (демо)', comment: 'Предоплата по заказу З-0001' }),
  op(10, 'expense', '2027-02-03', 'acc-bank', 45000, { category: 'Реклама', counterparty: 'Рекламное агентство (демо)', comment: 'Продвижение за февраль' }),
  op(11, 'expense', '2027-02-04', 'acc-bank', 38500, { category: 'Лаборатория', counterparty: 'Зуботехническая лаборатория (демо)', comment: 'Коронки за январь' }),
  op(12, 'expense', '2027-02-05', 'acc-bank', 120000, { category: 'Зарплата', counterparty: 'Аванс сотрудникам', comment: 'Аванс за февраль' }),
  op(13, 'expense', '2027-02-05', 'acc-bank', 36000, { category: 'Налоги и взносы', counterparty: 'Страховые взносы' }),
  op(14, 'expense', '2027-02-05', 'acc-bank', 6400, { category: 'Связь и программы', counterparty: 'Интернет и телефон' }),
  op(15, 'transfer', '2027-02-06', 'acc-till', 60000, { toAccountId: 'acc-bank', comment: 'Сдача наличных в банк' }),
];

export const warehouses: Warehouse[] = [
  { id: 'w-main', name: 'Основной склад' },
  { id: 'w-r1', name: 'Кабинет 1' },
  { id: 'w-r2', name: 'Кабинет 2' },
];

export const suppliers = ['ДентаСнаб (демо)', 'МедРасходник (демо)'];

const mat = (id: string, name: string, category: string, unit: string, packUnit: string, packSize: number, minQty: number, price: number, medicine?: boolean): Material => ({
  id,
  name,
  category,
  unit,
  packUnit,
  packSize,
  minQty,
  packPriceKop: rub(price),
  medicine,
});

export const materials: Material[] = [
  mat('m-artic', 'Артикаин 4 % с эпинефрином 1:100 000', 'Анестезия', 'карп.', 'упаковка', 50, 100, 3600, true),
  mat('m-needle', 'Игла карпульная 30G', 'Анестезия', 'шт.', 'упаковка', 100, 100, 900),
  mat('m-comp', 'Композит светоотверждаемый A2', 'Терапия', 'шпр.', 'шприц', 1, 6, 2900),
  mat('m-bond', 'Адгезив 5-го поколения', 'Терапия', 'фл.', 'флакон', 1, 2, 4200),
  mat('m-file', 'Файл ротационный 25/.06', 'Эндодонтия', 'шт.', 'блистер', 6, 24, 3300),
  mat('m-gutta', 'Штифт гуттаперчевый № 25', 'Эндодонтия', 'шт.', 'упаковка', 60, 60, 700),
  mat('m-glove', 'Перчатки нитриловые M', 'Расходные', 'пар', 'упаковка', 50, 300, 550),
  mat('m-mask', 'Маска медицинская', 'Расходные', 'шт.', 'упаковка', 50, 200, 250),
  mat('m-saliva', 'Слюноотсос', 'Расходные', 'шт.', 'упаковка', 100, 200, 350),
];

let ln = 0;
const line = (materialId: string, packs: number, lot: string, expiry: string | undefined, price: number): SupplyLine => ({
  id: `sl-${++ln}`,
  materialId,
  packs,
  lot,
  expiry,
  packPriceKop: rub(price),
});

export const supplies: Supply[] = [
  {
    id: 'sp-1',
    number: 'П-0001',
    date: '2027-02-03',
    supplier: 'ДентаСнаб (демо)',
    invoiceNo: '118',
    warehouseId: 'w-main',
    lines: [
      line('m-artic', 4, 'A2611', '2028-05-31', 3600),
      line('m-needle', 4, 'N0310', '2030-01-31', 900),
      line('m-comp', 8, 'C7781', '2028-11-30', 2900),
      line('m-bond', 2, 'B1190', '2027-04-15', 4200),
      line('m-file', 3, 'F2200', undefined, 3300),
      line('m-gutta', 2, 'G0551', '2029-06-30', 700),
    ],
    createdBy: MANAGER,
    createdAt: at('2027-02-03', 12),
    pricesCheckedAt: at('2027-02-03', 12),
  },
  {
    id: 'sp-2',
    number: 'П-0002',
    date: '2027-02-05',
    supplier: 'МедРасходник (демо)',
    invoiceNo: 'МР-77',
    orderId: 'mo-1',
    warehouseId: 'w-main',
    lines: [line('m-glove', 6, 'GL-09', '2031-01-31', 550), line('m-mask', 10, 'MS-41', '2027-02-07', 250), line('m-saliva', 3, 'SL-12', undefined, 350)],
    createdBy: ASSISTANT,
    createdAt: at('2027-02-05', 15),
  },
];

const from = (id: string, lineId: string, warehouseId: string, qty: number): Batch => {
  const l = supplies.flatMap((s) => s.lines).find((x) => x.id === lineId)!;
  return { id, materialId: l.materialId, warehouseId, lot: l.lot, expiry: l.expiry, qty, packPriceKop: l.packPriceKop, supplyLineId: l.id };
};

/** Приход минус перемещения и списания ниже: остатки сходятся с документами. */
export const batches: Batch[] = [
  from('b-1', 'sl-1', 'w-main', 100),
  from('b-2', 'sl-1', 'w-r1', 44),
  from('b-3', 'sl-1', 'w-r2', 50),
  from('b-4', 'sl-2', 'w-main', 200),
  from('b-5', 'sl-2', 'w-r1', 100),
  from('b-6', 'sl-2', 'w-r2', 100),
  from('b-7', 'sl-3', 'w-main', 8),
  from('b-8', 'sl-4', 'w-main', 2),
  from('b-9', 'sl-5', 'w-main', 18),
  from('b-10', 'sl-6', 'w-main', 120),
  from('b-11', 'sl-7', 'w-main', 200),
  from('b-12', 'sl-7', 'w-r1', 50),
  from('b-13', 'sl-7', 'w-r2', 30),
  from('b-14', 'sl-8', 'w-main', 500),
  from('b-15', 'sl-9', 'w-main', 300),
];

export const materialOrders: MaterialOrder[] = [
  {
    id: 'mo-1',
    number: 'З-0001',
    supplier: 'МедРасходник (демо)',
    status: 'partial',
    lines: [
      { materialId: 'm-glove', packs: 6, receivedPacks: 6, packPriceKop: rub(550) },
      { materialId: 'm-mask', packs: 10, receivedPacks: 10, packPriceKop: rub(250) },
      { materialId: 'm-saliva', packs: 5, receivedPacks: 3, packPriceKop: rub(350) },
    ],
    createdAt: at('2027-02-02', 10),
    createdBy: ASSISTANT,
    decidedAt: at('2027-02-02', 14),
    decidedBy: MANAGER,
  },
  {
    id: 'mo-2',
    number: 'З-0002',
    supplier: 'ДентаСнаб (демо)',
    status: 'review',
    lines: [{ materialId: 'm-file', packs: 5, receivedPacks: 0, packPriceKop: rub(3300) }],
    comment: 'Файлов меньше минимума, на неделе 4 эндодонтии',
    createdAt: at('2027-02-08', 9, 20),
    createdBy: ASSISTANT,
  },
];

const allLots = (materialId: string, lineId: string, qty: number, batchId: string, toBatchId?: string) => {
  const l = supplies.flatMap((s) => s.lines).find((x) => x.id === lineId)!;
  return { materialId, qty, lots: [{ batchId, toBatchId, lot: l.lot, expiry: l.expiry, qty }] };
};

export const stockMoves: StockMove[] = [
  { id: 'mv-1', number: 'М-0001', kind: 'transfer', date: '2027-02-04', fromId: 'w-main', toId: 'w-r1', lines: [allLots('m-artic', 'sl-1', 50, 'b-1', 'b-2'), allLots('m-needle', 'sl-2', 100, 'b-4', 'b-5')], createdBy: ASSISTANT, createdAt: at('2027-02-04', 16) },
  { id: 'mv-2', number: 'М-0002', kind: 'transfer', date: '2027-02-04', fromId: 'w-main', toId: 'w-r2', lines: [allLots('m-artic', 'sl-1', 50, 'b-1', 'b-3'), allLots('m-needle', 'sl-2', 100, 'b-4', 'b-6')], createdBy: ASSISTANT, createdAt: at('2027-02-04', 16, 10) },
  { id: 'mv-3', number: 'М-0003', kind: 'transfer', date: '2027-02-06', fromId: 'w-main', toId: 'w-r1', lines: [allLots('m-glove', 'sl-7', 50, 'b-11', 'b-12')], createdBy: ASSISTANT, createdAt: at('2027-02-06', 8, 40) },
  { id: 'mv-4', number: 'М-0004', kind: 'transfer', date: '2027-02-06', fromId: 'w-main', toId: 'w-r2', lines: [allLots('m-glove', 'sl-7', 50, 'b-11', 'b-13')], createdBy: ASSISTANT, createdAt: at('2027-02-06', 8, 45) },
  { id: 'mv-5', number: 'М-0005', kind: 'writeoff', date: '2027-02-06', fromId: 'w-r1', reason: 'Расход на приёмах', lines: [allLots('m-artic', 'sl-1', 6, 'b-2')], createdBy: ASSISTANT, createdAt: at('2027-02-06', 21, 30) },
  { id: 'mv-6', number: 'М-0006', kind: 'writeoff', date: '2027-02-06', fromId: 'w-r2', reason: 'Расход на приёмах', lines: [allLots('m-glove', 'sl-7', 20, 'b-13')], createdBy: ASSISTANT, createdAt: at('2027-02-06', 21, 35) },
];

/** Строки по партиям склада: patch — сколько нашли, если не столько, сколько числилось. */
const counted = (warehouseId: string, batchIds: string[], patch: Record<string, number> = {}) => {
  const list = batches.filter((b) => b.warehouseId === warehouseId && batchIds.includes(b.id));
  return {
    lines: list.map((b) => ({ batchId: b.id, materialId: b.materialId, lot: b.lot, expiry: b.expiry, expectedQty: b.qty, countedQty: patch[b.id] ?? b.qty, packPriceKop: b.packPriceKop })),
    counts: list.map((b) => ({ batchId: b.id, expectedQty: b.qty, countedQty: patch[b.id] ?? b.qty })),
  };
};

/** Проведённый документ без расхождений и посчитанный черновик с недостачей и излишком. */
export const inventories: (Inventory & { counts: { batchId: string; countedQty: number; expectedQty: number }[] })[] = [
  {
    id: 'inv-1',
    number: 'И-0001',
    date: '2027-02-05',
    warehouseId: 'w-r2',
    status: 'applied',
    responsible: 'Сорокин А. П.',
    comment: 'Проверка кабинета после первой раскладки',
    ...counted('w-r2', ['b-3', 'b-6']),
    found: [],
    createdBy: ASSISTANT,
    createdAt: at('2027-02-05', 21, 10),
    applied: { at: at('2027-02-05', 21, 40), by: ASSISTANT },
  },
  {
    id: 'inv-2',
    number: 'И-0002',
    date: '2027-02-08',
    warehouseId: 'w-main',
    status: 'draft',
    responsible: 'Белкина Ю. О.',
    comment: 'Плановая, раз в месяц',
    ...counted('w-main', batches.map((b) => b.id), { 'b-11': 192, 'b-4': 203, 'b-9': 17 }),
    found: [{ id: 'fd-1', materialId: 'm-bond', qty: 1, lot: 'B1204', expiry: '2027-09-30' }],
    createdBy: ASSISTANT,
    createdAt: at('2027-02-08', 8, 30),
  },
];

/** Порядок складских документов по времени проведения. */
export const stockJournal = ['sp-1', 'mv-1', 'mv-2', 'sp-2', 'inv-1', 'mv-3', 'mv-4', 'mv-5', 'mv-6'];
