/** Демо-данные финансов и материалов. Поставщики, цены и остатки вымышлены. */
import { FEE_CATEGORY, HOLDING_CATEGORY, INVESTMENT_CATEGORY, MATERIALS_CATEGORY, type FinAccount, type FinOperation } from '../../domain/finance';
import type { Batch, Inventory, Material, MaterialOrder, StockMove, Supply, SupplyLine, Warehouse } from '../../domain/materials';
import { clinicIso } from '../../domain/time';
import { rooms } from './fixtures';
import { allReceipts } from './history';

const rub = (n: number) => n * 100;
const at = (date: string, h: number, m = 0) => clinicIso(date, h * 60 + m);
const MANAGER = 'Управляющий';
const ASSISTANT = 'Белкина Ю. О.';

export const FINANCE_START = '2027-01-01';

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

/** Сумма по картам и СБП за дни с from по день перед before. */
const cardsOf = (from: string, before: string) =>
  allReceipts
    .filter((r) => r.createdAt >= from && r.createdAt < before)
    .flatMap((r) => r.tenders)
    .filter((t) => t.method !== 'cash')
    .reduce((n, t) => n + t.amountKop, 0) / 100;
/** Банк зачисляет карты за вычетом 2 % комиссии. */
const feeOf = (cards: number) => Math.round(cards * 0.02);
const cardsRub = cardsOf('2027-02-01', '2027-02-06');
const feeRub = feeOf(cardsRub);
const cardsJanRub = cardsOf(FINANCE_START, '2027-02-01');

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
  op(16, 'expense', '2027-02-05', 'acc-bank', 75000, { category: HOLDING_CATEGORY, counterparty: 'Управляющая компания (демо)', comment: 'Управление и бухгалтерия за февраль' }),
  op(17, 'expense', '2027-02-03', 'acc-bank', 340000, { category: INVESTMENT_CATEGORY, counterparty: 'ДентТехника (демо)', comment: 'Предоплата за вторую установку' }),
  // Январь: чтобы «Прошлый месяц» и остаток на начало февраля в отчётах были с цифрами.
  op(18, 'income', '2027-01-11', 'acc-bank', 700000, { category: 'Взнос собственника', comment: 'Запуск клиники' }),
  op(19, 'expense', '2027-01-12', 'acc-bank', 280000, { category: 'Аренда и коммунальные', counterparty: 'Арендодатель', comment: 'Аренда за январь' }),
  op(20, 'expense', '2027-01-15', 'acc-bank', 45000, { category: 'Реклама', counterparty: 'Рекламное агентство (демо)', comment: 'Продвижение за январь' }),
  op(21, 'expense', '2027-01-20', 'acc-bank', 58000, { category: MATERIALS_CATEGORY, comment: 'Стартовый запас расходников' }),
  op(22, 'expense', '2027-01-22', 'acc-bank', 6400, { category: 'Связь и программы', counterparty: 'Интернет и телефон' }),
  op(23, 'transfer', '2027-01-31', 'acc-transit', cardsJanRub - feeOf(cardsJanRub), { toAccountId: 'acc-bank', comment: 'Зачисление эквайринга за январь' }),
  op(24, 'expense', '2027-01-31', 'acc-transit', feeOf(cardsJanRub), { category: FEE_CATEGORY, transferId: 'fo-23' }),
  op(25, 'expense', '2027-01-31', 'acc-bank', 410000, { category: 'Зарплата', counterparty: 'Зарплата сотрудников', comment: 'Зарплата за январь' }),
  op(26, 'expense', '2027-01-31', 'acc-bank', 123000, { category: 'Налоги и взносы', counterparty: 'Страховые взносы' }),
  op(27, 'expense', '2027-01-29', 'acc-bank', 64000, { category: 'Лаборатория', counterparty: 'Зуботехническая лаборатория (демо)', comment: 'Работы за январь' }),
  op(28, 'expense', '2027-01-29', 'acc-bank', 75000, { category: HOLDING_CATEGORY, counterparty: 'Управляющая компания (демо)', comment: 'Управление и бухгалтерия за январь' }),
];

export const warehouses: Warehouse[] = [
  { id: 'w-main', name: 'Основной склад' },
  { id: 'w-r1', name: 'Кабинет 1' },
  { id: 'w-r2', name: 'Кабинет 2' },
];

export const suppliers = ['ДентаСнаб (демо)', 'МедРасходник (демо)', 'ИмплантТрейд (демо)'];
/** Домен example не существует: письма из демо никуда не уходят. */
export const supplierEmails: Record<string, string> = { 'ДентаСнаб (демо)': 'zakaz@dentasnab.example', 'МедРасходник (демо)': 'opt@medrashodnik.example', 'ИмплантТрейд (демо)': 'order@implanttrade.example' };

const mat = (id: string, name: string, category: string, unit: string, packUnit: string, packSize: number, minQty: number, price: number, rest: Partial<Material> = {}): Material => ({
  id,
  name,
  category,
  unit,
  packUnit,
  packSize,
  minQty,
  packPriceKop: rub(price),
  ...rest,
});

export const materials: Material[] = [
  mat('m-artic', 'Артикаин 4 % с эпинефрином 1:100 000', 'Анестезия', 'карп.', 'упаковка', 50, 100, 3600, { medicine: true }),
  mat('m-needle', 'Игла карпульная', 'Анестезия', 'шт.', 'упаковка', 100, 100, 900, { specs: '30G, 0,3 × 21 мм' }),
  mat('m-comp', 'Композит светоотверждаемый', 'Терапия', 'шпр.', 'шприц', 1, 6, 2900, { specs: 'Оттенок A2, 4 г' }),
  mat('m-bond', 'Адгезив 5-го поколения', 'Терапия', 'фл.', 'флакон', 1, 2, 4200),
  mat('m-file', 'Файл ротационный 25/.06', 'Эндодонтия', 'шт.', 'блистер', 6, 24, 3300),
  mat('m-gutta', 'Штифт гуттаперчевый № 25', 'Эндодонтия', 'шт.', 'упаковка', 60, 60, 700),
  mat('m-glove', 'Перчатки нитриловые', 'Расходные', 'пар', 'упаковка', 50, 300, 550, { specs: 'Размер M' }),
  mat('m-mask', 'Маска медицинская', 'Расходные', 'шт.', 'упаковка', 50, 200, 250),
  mat('m-saliva', 'Слюноотсос', 'Расходные', 'шт.', 'упаковка', 100, 200, 350),
  mat('m-impl-40', 'Имплантат Osstem TS III', 'Имплантаты', 'шт.', 'штука', 1, 2, 12500, { specs: 'Диаметр 4,0 мм, длина 10 мм', implant: true }),
  mat('m-impl-45', 'Имплантат Osstem TS III (4,5)', 'Имплантаты', 'шт.', 'штука', 1, 2, 12500, { specs: 'Диаметр 4,5 мм, длина 10 мм', implant: true }),
  mat('m-heal', 'Формирователь десны', 'Имплантаты', 'шт.', 'штука', 1, 2, 2400, { specs: 'Диаметр 5,0 мм, высота 4 мм', implant: true }),
];

let ln = 0;
const line = (materialId: string, packs: number, price: number): SupplyLine => ({
  id: `sl-${++ln}`,
  materialId,
  packs,
  specs: materials.find((m) => m.id === materialId)?.specs,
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
      line('m-artic', 4, 3600),
      line('m-needle', 4, 900),
      line('m-comp', 8, 2900),
      line('m-bond', 2, 4200),
      line('m-file', 3, 3300),
      line('m-gutta', 2, 700),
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
    lines: [line('m-glove', 6, 550), line('m-mask', 10, 250), line('m-saliva', 3, 350)],
    createdBy: ASSISTANT,
    createdAt: at('2027-02-05', 15),
  },
];

const from = (id: string, lineId: string, warehouseId: string, qty: number): Batch => {
  const l = supplies.flatMap((s) => s.lines).find((x) => x.id === lineId)!;
  return { id, materialId: l.materialId, warehouseId, qty, packPriceKop: l.packPriceKop, supplyLineId: l.id };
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
    revision: 1,
    sent: { at: at('2027-02-02', 10, 5), by: ASSISTANT, to: 'opt@medrashodnik.example', revision: 1 },
  },
  {
    id: 'mo-2',
    number: 'З-0002',
    supplier: 'ДентаСнаб (демо)',
    status: 'approved',
    revision: 1,
    lines: [{ materialId: 'm-file', packs: 5, receivedPacks: 0, packPriceKop: rub(3300) }],
    comment: 'Нужны до 12 февраля',
    createdAt: at('2027-02-08', 9, 20),
    createdBy: ASSISTANT,
  },
  {
    id: 'mo-3',
    number: 'З-0003',
    supplier: 'ИмплантТрейд (демо)',
    status: 'approved',
    revision: 1,
    lines: [
      { materialId: 'm-impl-40', packs: 4, receivedPacks: 0, packPriceKop: rub(12500) },
      { materialId: 'm-heal', packs: 4, receivedPacks: 0, packPriceKop: rub(2400) },
    ],
    createdAt: at('2027-02-06', 10),
    createdBy: ASSISTANT,
    sent: { at: at('2027-02-06', 10, 5), by: ASSISTANT, to: 'order@implanttrade.example', revision: 1 },
  },
];

const allLots = (materialId: string, qty: number, batchId: string, toBatchId?: string) => ({ materialId, qty, lots: [{ batchId, toBatchId, qty }] });

export const stockMoves: StockMove[] = [
  { id: 'mv-1', number: 'М-0001', kind: 'transfer', date: '2027-02-04', fromId: 'w-main', toId: 'w-r1', lines: [allLots('m-artic', 50, 'b-1', 'b-2'), allLots('m-needle', 100, 'b-4', 'b-5')], createdBy: ASSISTANT, createdAt: at('2027-02-04', 16) },
  { id: 'mv-2', number: 'М-0002', kind: 'transfer', date: '2027-02-04', fromId: 'w-main', toId: 'w-r2', lines: [allLots('m-artic', 50, 'b-1', 'b-3'), allLots('m-needle', 100, 'b-4', 'b-6')], createdBy: ASSISTANT, createdAt: at('2027-02-04', 16, 10) },
  { id: 'mv-3', number: 'М-0003', kind: 'transfer', date: '2027-02-06', fromId: 'w-main', toId: 'w-r1', lines: [allLots('m-glove', 50, 'b-11', 'b-12')], createdBy: ASSISTANT, createdAt: at('2027-02-06', 8, 40) },
  { id: 'mv-4', number: 'М-0004', kind: 'transfer', date: '2027-02-06', fromId: 'w-main', toId: 'w-r2', lines: [allLots('m-glove', 50, 'b-11', 'b-13')], createdBy: ASSISTANT, createdAt: at('2027-02-06', 8, 45) },
  { id: 'mv-5', number: 'М-0005', kind: 'writeoff', date: '2027-02-06', fromId: 'w-r1', reason: 'Расход на приёмах', lines: [allLots('m-artic', 6, 'b-2')], createdBy: ASSISTANT, createdAt: at('2027-02-06', 21, 30) },
  { id: 'mv-6', number: 'М-0006', kind: 'writeoff', date: '2027-02-06', fromId: 'w-r2', reason: 'Расход на приёмах', lines: [allLots('m-glove', 20, 'b-13')], createdBy: ASSISTANT, createdAt: at('2027-02-06', 21, 35) },
];

/** Строки по материалам склада: patch — сколько нашли, если не столько, сколько числилось. */
const counted = (warehouseId: string, patch: Record<string, number> = {}) => {
  const list = batches.filter((b) => b.warehouseId === warehouseId).map((b) => ({ materialId: b.materialId, expectedQty: b.qty, countedQty: patch[b.materialId] ?? b.qty }));
  return { lines: list.map((l) => ({ ...l, diffKop: 0 })), counts: list };
};

/** Проведённый документ без расхождений и посчитанный черновик с недостачей и излишком. */
export const inventories: (Inventory & { counts: { materialId: string; countedQty: number; expectedQty: number }[] })[] = [
  {
    id: 'inv-1',
    number: 'И-0001',
    date: '2027-02-05',
    warehouseId: 'w-r2',
    status: 'applied',
    responsible: 'Сорокин А. П.',
    comment: 'Проверка кабинета после первой раскладки',
    // Перчатки приехали в кабинет на следующий день.
    lines: [
      { materialId: 'm-artic', expectedQty: 50, countedQty: 50, diffKop: 0 },
      { materialId: 'm-needle', expectedQty: 100, countedQty: 100, diffKop: 0 },
    ],
    counts: [],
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
    ...counted('w-main', { 'm-glove': 192, 'm-needle': 203, 'm-file': 17 }),
    found: [{ id: 'fd-1', materialId: 'm-heal', qty: 1 }],
    createdBy: ASSISTANT,
    createdAt: at('2027-02-08', 8, 30),
  },
];

/** Порядок складских документов по времени проведения. */
export const stockJournal = ['sp-1', 'mv-1', 'mv-2', 'sp-2', 'inv-1', 'mv-3', 'mv-4', 'mv-5', 'mv-6'];
