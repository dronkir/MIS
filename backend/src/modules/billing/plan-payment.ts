/**
 * Разнесение оплаты и признаки расчёта (КСС-04). Те же правила показывает экран оплаты
 * (web/src/domain/fiscal.ts), совпадение проверяет test/payment-match-web.test.ts.
 */
export const FISCAL_ATTRIBUTES = [
  'Аванс',
  'Предоплата 100%',
  'Предоплата',
  'Полный расчёт',
  'Частичный расчёт и кредит',
  'Передача в кредит',
  'Оплата кредита',
  'Полный расчёт, зачёт предоплаты',
] as const;
export type FiscalAttribute = (typeof FISCAL_ATTRIBUTES)[number];

export const MONEY_METHODS = ['cash', 'card', 'sbp'] as const;
export type MoneyMethod = (typeof MONEY_METHODS)[number];
export type TenderMethod = MoneyMethod | 'advance';
export interface Tender {
  kind: TenderMethod;
  amountKop: number;
}

export interface ChargeLine {
  id: string;
  name: string;
  dueKop: number;
  /** Услуга ещё не ушла в кредит: чек за неё в этот раз первый. */
  today: boolean;
}
export interface PlannedLine {
  id: string;
  name: string;
  amountKop: number;
  paidKop: number;
  creditKop: number;
  attribute: FiscalAttribute;
}
export interface PlannedReceipt {
  title: string;
  lines: PlannedLine[];
  tenders: Tender[];
}

/** Сначала аванс и банк, наличные последними. */
const TENDER_ORDER: TenderMethod[] = ['advance', 'card', 'sbp', 'cash'];
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

/** Сначала услуги визита, затем старый долг. Аванс зачитывается только в услуги визита. */
export function planPayment(lines: ChargeLine[], tenders: Tender[]): { receipts: PlannedReceipt[]; overpayKop: number } {
  let advanceLeft = sum(tenders.filter((t) => t.kind === 'advance').map((t) => t.amountKop));
  let moneyLeft = sum(tenders.filter((t) => t.kind !== 'advance').map((t) => t.amountKop));
  const planned = [...lines.filter((l) => l.today), ...lines.filter((l) => !l.today)].map((line) => {
    const fromAdvance = line.today ? Math.min(advanceLeft, line.dueKop) : 0;
    advanceLeft -= fromAdvance;
    const fromMoney = Math.min(moneyLeft, line.dueKop - fromAdvance);
    moneyLeft -= fromMoney;
    return { line, fromAdvance, paid: fromAdvance + fromMoney };
  });

  const visit = planned
    .filter((p) => p.line.today)
    .map(({ line, paid, fromAdvance }): PlannedLine => {
      const attribute = paid === line.dueKop ? (fromAdvance > 0 ? 'Полный расчёт, зачёт предоплаты' : 'Полный расчёт') : paid > 0 ? 'Частичный расчёт и кредит' : 'Передача в кредит';
      return { id: line.id, name: line.name, amountKop: line.dueKop, paidKop: paid, creditKop: line.dueKop - paid, attribute };
    });
  const debt = planned
    .filter((p) => !p.line.today && p.paid > 0)
    .map(({ line, paid }): PlannedLine => ({ id: line.id, name: line.name, amountKop: paid, paidKop: paid, creditKop: 0, attribute: 'Оплата кредита' }));

  const take = takeFrom(tenders);
  const receipts: PlannedReceipt[] = [];
  if (visit.length > 0) receipts.push({ title: 'Приход за услуги визита', lines: visit, tenders: take(sum(visit.map((l) => l.paidKop))) });
  if (debt.length > 0) receipts.push({ title: 'Приход в погашение долга', lines: debt, tenders: take(sum(debt.map((l) => l.paidKop))) });
  // Не нашедший места аванс — тоже излишек: молча его терять нельзя.
  return { receipts, overpayKop: moneyLeft + advanceLeft };
}

/** Берёт сумму из способов по порядку, каждый раз продолжая с остатка. */
export function takeFrom(tenders: Tender[]): (amountKop: number) => Tender[] {
  const pool = TENDER_ORDER.map((kind) => ({ kind, left: sum(tenders.filter((t) => t.kind === kind).map((t) => t.amountKop)) }));
  return (amountKop) => {
    let need = amountKop;
    return pool.flatMap((p) => {
      const x = Math.min(p.left, need);
      p.left -= x;
      need -= x;
      return x > 0 ? [{ kind: p.kind, amountKop: x }] : [];
    });
  };
}

/** Скидка по строкам: до рубля в пользу пациента, но не больше предела на визит. Возвращает размер скидки. */
export function discountOf(amountsKop: number[], percent: number, maxKop?: number | null): number[] {
  let left = maxKop ?? Number.MAX_SAFE_INTEGER;
  return amountsKop.map((amount) => {
    const d = Math.min(amount, left, Math.ceil((amount * percent) / 100 / 100) * 100);
    left -= d;
    return d;
  });
}
