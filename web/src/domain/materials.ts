import type { Iso, Kop } from './types';

/**
 * Учёт материалов (МАТ-01…05). Серии и сроки годности не ведём (решение 30.12): материал различают название и характеристики.
 * Заказ и поставка считаются в упаковках, остатки — в единицах расхода.
 * Цены необязательны в типах: сервер не отдаёт их без права materials.cost.view.
 */
export interface Material {
  id: string;
  name: string;
  category: string;
  /** Единица расхода: «карп.», «пар», «шт.». */
  unit: string;
  packUnit: string;
  packSize: number;
  /** Минимальный остаток по клинике в единицах расхода. */
  minQty: number;
  /** Оттенок, диаметр и длина, размер. Остаток общий на карточку, поэтому каждый размер — отдельный материал. */
  specs?: string;
  /** Лекарство: о выбытии напоминаем отметить в МДЛП. */
  medicine?: boolean;
  /** Имплант или деталь к нему: заказывают отдельно от расходных материалов. */
  implant?: boolean;
  /** Последняя закупочная цена упаковки. */
  packPriceKop?: Kop;
}

export interface Warehouse {
  id: string;
  name: string;
}

/** Остаток из одной поставки на одном складе. На экране не показываем: нужен, чтобы расход считался по своей цене. */
export interface Batch {
  id: string;
  materialId: string;
  warehouseId: string;
  qty: number;
  packPriceKop?: Kop;
  supplyLineId?: string;
  /** Партия поставлена на учёт оприходованием, а не поставкой. */
  receiptLineId?: string;
}

/** Согласования нет с 30.12: review и rejected остаются только у старых заказов. */
export type OrderStatus = 'review' | 'approved' | 'partial' | 'received' | 'rejected' | 'cancelled';

export const ORDER_STATUS: Record<OrderStatus, { label: string; tone: 'neutral' | 'info' | 'ok' | 'warn' | 'danger' }> = {
  review: { label: 'На согласовании', tone: 'warn' },
  approved: { label: 'Ждём поставку', tone: 'info' },
  partial: { label: 'Получен частично', tone: 'info' },
  received: { label: 'Получен', tone: 'ok' },
  rejected: { label: 'Отклонён', tone: 'danger' },
  cancelled: { label: 'Отменён', tone: 'neutral' },
};

export interface OrderLine {
  materialId: string;
  packs: number;
  receivedPacks: number;
  packPriceKop?: Kop;
}

export interface MaterialOrder {
  id: string;
  number: string;
  supplier: string;
  status: OrderStatus;
  lines: OrderLine[];
  comment?: string;
  createdAt: Iso;
  createdBy: string;
  decidedAt?: Iso;
  decidedBy?: string;
  /** Причина отклонения или отмены. */
  reason?: string;
  /** Растёт с каждой правкой: двое не затрут друг друга, и видно, какую версию получил поставщик. */
  revision?: number;
  /** Последняя отправка поставщику. */
  sent?: { at: Iso; by: string; to: string; revision: number };
}

export type OrderKind = 'material' | 'implant';
export const ORDER_KIND: Record<OrderKind, string> = { material: 'Материалы', implant: 'Импланты' };
export const kindOf = (m: Pick<Material, 'implant'> | undefined): OrderKind => (m?.implant ? 'implant' : 'material');
/** Импланты и расходные материалы в одном заказе не смешиваем, поэтому хватает первой строки. */
export const orderKind = (o: { lines: { materialId: string }[] }, materials: Material[]) => kindOf(materials.find((m) => m.id === o.lines[0]?.materialId));

export const isOpenOrder = (o: MaterialOrder) => o.status === 'approved' || o.status === 'partial';
/** Заказ правили после отправки: у поставщика старая версия. */
export const sentIsStale = (o: MaterialOrder) => Boolean(o.sent && o.sent.revision !== o.revision);

export const isEmail = (x: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x.trim());

/** Подпись письма: без неё поставщик не поймёт, кто заказал и куда везти. Сервер подставит данные клиники. */
export const LETTER_SIGNATURE = '[Название клиники, адрес доставки, телефон]';

/** Письмо поставщику. Закупочные цены в него не входят. Частично полученный заказ уходит остатком. */
export function orderLetter(o: MaterialOrder, materials: Material[]): { subject: string; text: string } {
  const what = orderKind(o, materials) === 'implant' ? 'имплантов' : 'материалов';
  const lines = o.lines
    .filter((l) => l.packs > l.receivedPacks)
    .map((l, n) => {
      const m = materials.find((x) => x.id === l.materialId);
      return `${n + 1}. ${m?.name}${m?.specs ? ` (${m.specs})` : ''}: ${l.packs - l.receivedPacks} уп.${m && m.packSize > 1 ? ` по ${m.packSize} ${m.unit}` : ''}`;
    });
  const stale = sentIsStale(o);
  const changed = stale ? 'Это новая версия заказа, предыдущее письмо не учитывайте.\n\n' : '';
  return {
    subject: `Заказ ${what} ${o.number}${stale ? ' (изменён)' : ''}`,
    text: `Здравствуйте!\n\n${changed}Просим поставить:\n${lines.join('\n')}\n${o.comment ? `\nКомментарий: ${o.comment}\n` : ''}\nПодтвердите, пожалуйста, наличие и дату поставки ответом на это письмо.\n\n${LETTER_SIGNATURE}`,
  };
}

export interface SupplyLine {
  id: string;
  materialId: string;
  packs: number;
  specs?: string;
  packPriceKop?: Kop;
}

/** Поступление от поставщика по накладной. */
export interface Supply {
  id: string;
  number: string;
  date: string;
  supplier: string;
  invoiceNo: string;
  orderId?: string;
  warehouseId: string;
  lines: SupplyLine[];
  createdBy: string;
  createdAt: Iso;
  /** Управляющая сверила цены с накладной. До этого поставку нельзя оплатить. */
  pricesCheckedAt?: Iso;
  cancelled?: { at: Iso; by: string; reason: string };
}

export type StockMoveKind = 'transfer' | 'writeoff';

export const WRITEOFF_REASONS = ['Расход на приёмах', 'Брак или бой', 'Недостача'];

/** Причина списания, которую ставит инвентаризация. */
export const WRITEOFF_SHORTAGE = 'Недостача';
/** Чем объясняется недостача: выбирают при проведении, иначе разбирать её через месяц уже не с чем. */
export const SHORTAGE_CAUSES = ['Расход не записали', 'Брак или бой не оформили', 'Причина не установлена'];

export interface MoveLine {
  materialId: string;
  qty: number;
  /** Из каких поставок взято: по ним считается стоимость и отмена. */
  lots: { batchId: string; toBatchId?: string; qty: number }[];
  /** Стоимость по закупочным ценам. */
  costKop?: Kop;
}

export interface StockMove {
  id: string;
  number: string;
  kind: StockMoveKind;
  date: string;
  fromId: string;
  toId?: string;
  reason?: string;
  /** Списание создано инвентаризацией: отдельно его не отменяют. */
  inventoryId?: string;
  /** Чем объясняется недостача. */
  cause?: string;
  lines: MoveLine[];
  createdBy: string;
  createdAt: Iso;
  cancelled?: { at: Iso; by: string; reason: string };
}

/** Строка инвентаризации: материал, сколько числилось и сколько нашли. */
export interface CountLine {
  materialId: string;
  /** Учётный остаток. В черновике появляется, когда посчитаны все материалы: сначала считают товар, а не переписывают цифру. */
  expectedQty?: number;
  /** Нет — материал ещё не посчитали. */
  countedQty?: number;
  /** После подсчёта материал двигали: прежняя цифра неверна, нужно посчитать заново. */
  recount?: boolean;
  /** Стоимость расхождения со знаком. */
  diffKop?: Kop;
}

/** Материал, который нашли на полке, а в учёте этого склада его нет. */
export interface FoundLine {
  id: string;
  materialId: string;
  /** В единицах расхода, как и остальной подсчёт. */
  qty: number;
  packPriceKop?: Kop;
}

/** batchId есть у излишка материала, который уже числился: его цена задана поставкой. У найденного его нет. */
export type ReceiptLine = FoundLine & { batchId?: string };

/** Оприходование: ставит на учёт излишки и материалы, найденные при инвентаризации. Поставщика и оплаты нет. */
export interface StockReceipt {
  id: string;
  number: string;
  date: string;
  warehouseId: string;
  /** Основание. */
  inventoryId: string;
  lines: ReceiptLine[];
  createdBy: string;
  createdAt: Iso;
  /** Управляющая подтвердила цены. До этого стоит цена последней поставки. */
  pricesCheckedAt?: Iso;
}

export type InventoryStatus = 'draft' | 'applied' | 'cancelled';

export const INVENTORY_STATUS: Record<InventoryStatus, { label: string; tone: 'neutral' | 'ok' | 'info' }> = {
  draft: { label: 'Черновик', tone: 'info' },
  applied: { label: 'Проведена', tone: 'ok' },
  cancelled: { label: 'Отменена', tone: 'neutral' },
};

export interface Inventory {
  id: string;
  number: string;
  date: string;
  warehouseId: string;
  status: InventoryStatus;
  /** Материально ответственный: подписывает ведомость. */
  responsible: string;
  comment?: string;
  lines: CountLine[];
  found: FoundLine[];
  /** Документы, которые меняют остатки. Появляются при проведении: излишки и найденное, недостача. */
  receiptId?: string;
  writeoffId?: string;
  createdBy: string;
  createdAt: Iso;
  applied?: { at: Iso; by: string };
  cancelled?: { at: Iso; by: string; reason: string };
}

export const isCounted = (l: CountLine) => l.countedQty !== undefined && !l.recount;
export const allCounted = (lines: CountLine[]) => lines.every(isCounted);
/** Расхождение строки: минус — недостача. undefined, пока посчитано не всё. */
export const lineDiff = (l: CountLine) => (l.countedQty === undefined || l.expectedQty === undefined ? undefined : l.countedQty - l.expectedQty);

/** Недостача и излишек отдельно: сложенные вместе, они прячут друг друга. Суммы нет, если цены скрыты правами. */
export function inventoryDiff(inv: Inventory): { short: number; over: number; shortKop?: Kop; overKop?: Kop } {
  const out = { short: 0, over: 0, shortKop: 0, overKop: 0 };
  let priced = true;
  for (const l of inv.lines) {
    const diff = lineDiff(l);
    if (!diff) continue;
    if (l.diffKop === undefined) priced = false;
    const side = diff < 0 ? 'short' : 'over';
    out[side] += 1;
    out[`${side}Kop`] += Math.abs(l.diffKop ?? 0);
  }
  return priced ? out : { short: out.short, over: out.over };
}

/** Стоимость строк в единицах расхода. undefined, если цены скрыты правами. */
export function unitsValue(lines: { materialId: string; qty: number; packPriceKop?: Kop }[], materials: Material[]): Kop | undefined {
  let sum = 0;
  for (const l of lines) {
    const m = materials.find((x) => x.id === l.materialId);
    if (!m || l.packPriceKop === undefined) return undefined;
    sum += Math.round((l.qty * l.packPriceKop) / m.packSize);
  }
  return sum;
}

/** Откуда находка могла взяться на самом деле: тогда нужен другой документ, а не оприходование. */
export function foundHints(materialId: string, warehouseId: string, batches: Batch[], orders: MaterialOrder[]): { otherWarehouseIds: string[]; orders: string[] } {
  if (!materialId) return { otherWarehouseIds: [], orders: [] };
  return {
    otherWarehouseIds: [...new Set(batches.filter((b) => b.warehouseId !== warehouseId && b.qty > 0 && b.materialId === materialId).map((b) => b.warehouseId))],
    orders: orders.filter((o) => isOpenOrder(o) && o.lines.some((l) => l.materialId === materialId && l.packs > l.receivedPacks)).map((o) => o.number),
  };
}

/** Подбор поставок под количество: первой уходит более ранняя. null — столько нет. */
export function allocate(batches: Batch[], qty: number): { batch: Batch; qty: number }[] | null {
  let left = qty;
  const out: { batch: Batch; qty: number }[] = [];
  for (const batch of batches) {
    if (left <= 0) break;
    const take = Math.min(batch.qty, left);
    if (take > 0) out.push({ batch, qty: take });
    left -= take;
  }
  return left > 0 ? null : out;
}

export const inStock = (batches: Batch[], warehouseId: string, materialId: string) => batches.filter((b) => b.warehouseId === warehouseId && b.materialId === materialId && b.qty > 0);

export const sumQty = (list: { qty: number }[]) => list.reduce((n, x) => n + x.qty, 0);

/** Стоимость остатка. undefined, если цены скрыты правами. */
export function batchesValue(batches: Batch[], materials: Material[]): Kop | undefined {
  let sum = 0;
  for (const b of batches) {
    const m = materials.find((x) => x.id === b.materialId);
    if (!m || b.packPriceKop === undefined) return undefined;
    sum += (b.qty * b.packPriceKop) / m.packSize;
  }
  return Math.round(sum);
}

export function linesTotal(lines: { packs: number; packPriceKop?: Kop }[]): Kop | undefined {
  if (lines.some((l) => l.packPriceKop === undefined)) return undefined;
  return lines.reduce((n, l) => n + l.packs * l.packPriceKop!, 0);
}

const OPEN_ORDER: OrderStatus[] = ['review', 'approved', 'partial'];

/** Сколько единиц уже едет: чтобы не заказать дважды. */
export function onOrderQty(orders: MaterialOrder[], m: Material): number {
  return orders
    .filter((o) => OPEN_ORDER.includes(o.status))
    .flatMap((o) => o.lines)
    .filter((l) => l.materialId === m.id)
    .reduce((n, l) => n + Math.max(0, l.packs - l.receivedPacks) * m.packSize, 0);
}

export interface StockRow {
  material: Material;
  /** Остаток по выбранным складам. */
  qty: number;
  /** Остаток по всей клинике: с ним сравнивается минимум. */
  clinicQty: number;
  onOrder: number;
  low: boolean;
  byWarehouse: { warehouseId: string; qty: number }[];
  /** Сколько упаковок заказать, чтобы вернуться к двум минимумам. */
  suggestPacks: number;
}

export function stockRows(materials: Material[], batches: Batch[], orders: MaterialOrder[], warehouseId?: string): StockRow[] {
  return materials.map((material) => {
    const all = batches.filter((b) => b.materialId === material.id && b.qty > 0);
    const clinicQty = sumQty(all);
    const onOrder = onOrderQty(orders, material);
    const low = clinicQty < material.minQty;
    const lack = material.minQty * 2 - clinicQty - onOrder;
    return {
      material,
      qty: sumQty(all.filter((b) => !warehouseId || b.warehouseId === warehouseId)),
      clinicQty,
      onOrder,
      low,
      byWarehouse: [...new Set(all.map((b) => b.warehouseId))].map((id) => ({ warehouseId: id, qty: sumQty(all.filter((b) => b.warehouseId === id)) })),
      suggestPacks: low && lack > 0 ? Math.ceil(lack / material.packSize) : 0,
    };
  });
}
