import type { Iso, Kop } from './types';

/**
 * Учёт материалов (МАТ-01…05). Заказ и поставка считаются в упаковках, остатки — в единицах расхода.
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
  /** Лекарство: нужны серия, срок и выбытие в МДЛП. */
  medicine?: boolean;
  /** Последняя закупочная цена упаковки. */
  packPriceKop?: Kop;
}

export interface Warehouse {
  id: string;
  name: string;
}

/** Остаток одной партии на одном складе. */
export interface Batch {
  id: string;
  materialId: string;
  warehouseId: string;
  lot: string;
  expiry?: string; // YYYY-MM-DD
  qty: number;
  packPriceKop?: Kop;
  supplyLineId?: string;
  /** Партия поставлена на учёт оприходованием, а не поставкой. */
  receiptLineId?: string;
}

export type OrderStatus = 'review' | 'approved' | 'partial' | 'received' | 'rejected' | 'cancelled';

export const ORDER_STATUS: Record<OrderStatus, { label: string; tone: 'neutral' | 'info' | 'ok' | 'warn' | 'danger' }> = {
  review: { label: 'На согласовании', tone: 'warn' },
  approved: { label: 'Согласован, ждём поставку', tone: 'info' },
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
}

export interface SupplyLine {
  id: string;
  materialId: string;
  packs: number;
  lot: string;
  expiry?: string;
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

export const WRITEOFF_EXPIRED = 'Истёк срок годности';
export const WRITEOFF_REASONS = ['Расход на приёмах', WRITEOFF_EXPIRED, 'Брак или бой', 'Недостача'];

/** Причина списания, которую ставит инвентаризация. */
export const WRITEOFF_SHORTAGE = 'Недостача';
/** Чем объясняется недостача: выбирают при проведении, иначе разбирать её через месяц уже не с чем. */
export const SHORTAGE_CAUSES = ['Расход не записали', 'Брак или бой не оформили', 'Причина не установлена'];

export interface MoveLine {
  materialId: string;
  qty: number;
  /** Из каких партий взято. */
  lots: { batchId: string; toBatchId?: string; lot: string; expiry?: string; qty: number }[];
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

/** Строка инвентаризации: партия, сколько числилось и сколько нашли. */
export interface CountLine {
  batchId: string;
  materialId: string;
  lot: string;
  expiry?: string;
  /** Учётный остаток. В черновике появляется, когда посчитаны все партии: сначала считают товар, а не переписывают цифру. */
  expectedQty?: number;
  /** Нет — партию ещё не посчитали. */
  countedQty?: number;
  /** После подсчёта партию двигали: прежняя цифра неверна, нужно посчитать заново. */
  recount?: boolean;
  packPriceKop?: Kop;
}

/** Партия, которую нашли на полке, а в учёте этого склада её нет. */
export interface FoundLine {
  id: string;
  materialId: string;
  /** В единицах расхода, как и остальной подсчёт. */
  qty: number;
  lot: string;
  expiry?: string;
  packPriceKop?: Kop;
}

/** batchId есть у излишка в известной партии: его цена уже задана поставкой. У новой партии его нет. */
export type ReceiptLine = FoundLine & { batchId?: string };

/** Оприходование: ставит на учёт излишки и партии, найденные при инвентаризации. Поставщика и оплаты нет. */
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
/** Расхождение строки: минус — недостача. undefined, пока посчитаны не все партии. */
export const lineDiff = (l: CountLine) => (l.countedQty === undefined || l.expectedQty === undefined ? undefined : l.countedQty - l.expectedQty);

/** Недостача и излишек отдельно: сложенные вместе, они прячут друг друга. Суммы нет, если цены скрыты правами. */
export function inventoryDiff(inv: Inventory, materials: Material[]): { short: number; over: number; shortKop?: Kop; overKop?: Kop } {
  const out = { short: 0, over: 0, shortKop: 0, overKop: 0 };
  let priced = true;
  for (const l of inv.lines) {
    const diff = lineDiff(l);
    if (!diff) continue;
    const kop = lineDiffKop(l, materials);
    if (kop === undefined) priced = false;
    const side = diff < 0 ? 'short' : 'over';
    out[side] += 1;
    out[`${side}Kop`] += Math.abs(kop ?? 0);
  }
  return priced ? out : { short: out.short, over: out.over };
}

export function lineDiffKop(l: CountLine, materials: Material[]): Kop | undefined {
  const diff = lineDiff(l);
  const m = materials.find((x) => x.id === l.materialId);
  if (diff === undefined || !m || l.packPriceKop === undefined) return undefined;
  return Math.round((diff * l.packPriceKop) / m.packSize);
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

type LotKey = { materialId: string; lot: string; expiry?: string };
const lotText = (lot: string) => lot.trim().toLowerCase();
/** Одна и та же партия. Серия без учёта регистра; если серии нет, различает срок. */
export const sameLot = (a: LotKey, b: LotKey) => a.materialId === b.materialId && lotText(a.lot) === lotText(b.lot) && (lotText(a.lot) !== '' || (a.expiry ?? '') === (b.expiry ?? ''));

/** Откуда находка могла взяться на самом деле: тогда нужен другой документ, а не оприходование. */
export function foundHints(line: LotKey, warehouseId: string, batches: Batch[], orders: MaterialOrder[]): { otherWarehouseIds: string[]; orders: string[] } {
  if (!line.materialId) return { otherWarehouseIds: [], orders: [] };
  return {
    otherWarehouseIds: line.lot.trim() ? [...new Set(batches.filter((b) => b.warehouseId !== warehouseId && b.qty > 0 && sameLot(b, line)).map((b) => b.warehouseId))] : [],
    orders: orders.filter((o) => (o.status === 'approved' || o.status === 'partial') && o.lines.some((l) => l.materialId === line.materialId && l.packs > l.receivedPacks)).map((o) => o.number),
  };
}

/** Срок годности действует до конца указанного дня. */
export const isExpired = (b: { expiry?: string }, today: string) => Boolean(b.expiry && b.expiry < today);

/** FEFO: первым уходит то, что раньше истекает; партии без срока — последними. */
export const byExpiry = (a: { expiry?: string }, b: { expiry?: string }) => (a.expiry ?? '9999').localeCompare(b.expiry ?? '9999');

/** Подбор партий под количество. null — столько нет. */
export function allocate(batches: Batch[], qty: number): { batch: Batch; qty: number }[] | null {
  let left = qty;
  const out: { batch: Batch; qty: number }[] = [];
  for (const batch of [...batches].sort(byExpiry)) {
    if (left <= 0) break;
    const take = Math.min(batch.qty, left);
    if (take > 0) out.push({ batch, qty: take });
    left -= take;
  }
  return left > 0 ? null : out;
}

/** Партии склада, доступные операции: просроченное можно только списать. */
export function availableFor(batches: Batch[], warehouseId: string, materialId: string, today: string, kind: StockMoveKind, reason?: string): Batch[] {
  return batches.filter((b) => {
    if (b.warehouseId !== warehouseId || b.materialId !== materialId || b.qty <= 0) return false;
    const expired = isExpired(b, today);
    if (kind === 'writeoff' && reason === WRITEOFF_EXPIRED) return expired;
    if (kind === 'transfer' || reason === 'Расход на приёмах') return !expired;
    return true;
  });
}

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

/** Сколько единиц уже едет или ждёт согласования: чтобы не заказать дважды. */
export function onOrderQty(orders: MaterialOrder[], m: Material): number {
  return orders
    .filter((o) => OPEN_ORDER.includes(o.status))
    .flatMap((o) => o.lines)
    .filter((l) => l.materialId === m.id)
    .reduce((n, l) => n + Math.max(0, l.packs - l.receivedPacks) * m.packSize, 0);
}

export interface StockRow {
  material: Material;
  /** Годный остаток по выбранным складам. */
  qty: number;
  /** Годный остаток по всей клинике: с ним сравнивается минимум. */
  clinicQty: number;
  expiredQty: number;
  onOrder: number;
  low: boolean;
  nearestExpiry?: string;
  batches: Batch[];
  /** Сколько упаковок заказать, чтобы вернуться к двум минимумам. */
  suggestPacks: number;
}

export function stockRows(materials: Material[], batches: Batch[], orders: MaterialOrder[], today: string, warehouseId?: string): StockRow[] {
  return materials.map((material) => {
    const all = batches.filter((b) => b.materialId === material.id && b.qty > 0);
    const shown = all.filter((b) => !warehouseId || b.warehouseId === warehouseId).sort(byExpiry);
    const good = shown.filter((b) => !isExpired(b, today));
    const clinicQty = sumQty(all.filter((b) => !isExpired(b, today)));
    const onOrder = onOrderQty(orders, material);
    const low = clinicQty < material.minQty;
    const lack = material.minQty * 2 - clinicQty - onOrder;
    return {
      material,
      qty: sumQty(good),
      clinicQty,
      expiredQty: sumQty(shown) - sumQty(good),
      onOrder,
      low,
      nearestExpiry: good.find((b) => b.expiry)?.expiry,
      batches: shown,
      suggestPacks: low && lack > 0 ? Math.ceil(lack / material.packSize) : 0,
    };
  });
}
