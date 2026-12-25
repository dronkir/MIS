import type { FiscalAttribute, Kop, PaymentMethod } from './types';

/**
 * КСС-04: признак способа расчёта ставит система, кассир его не выбирает.
 * Правила — по 7 случаям из ТЗ (правка К-1 ревью дизайна).
 */
export const ATTRIBUTE_RULES: { when: string; attribute: string }[] = [
  { when: 'Аванс на счёт без перечня услуг', attribute: 'Аванс' },
  { when: 'Оплата этапа плана до оказания', attribute: 'Предоплата 100% / Предоплата' },
  { when: 'Оказано и оплачено сегодня', attribute: 'Полный расчёт' },
  { when: 'Оказано, оплачено частично', attribute: 'Частичный расчёт и кредит' },
  { when: 'Оказано, не оплачено', attribute: 'Передача в кредит' },
  { when: 'Оплата ранее оказанной услуги', attribute: 'Оплата кредита' },
  { when: 'Оказано в счёт аванса', attribute: 'Полный расчёт, зачёт предоплаты' },
];

export interface ChargeLine {
  id: string;
  name: string;
  /** Остаток к оплате по строке после скидки. */
  dueKop: Kop;
  /** true — оказано сегодня; false — долг за прошлые визиты. */
  today: boolean;
}

export type TenderKind = PaymentMethod | 'advance';

export interface Tender {
  kind: TenderKind;
  amountKop: Kop;
}

export interface PlannedLine {
  id: string;
  name: string;
  amountKop: Kop;
  paidKop: Kop;
  creditKop: Kop;
  attribute: FiscalAttribute;
}

export interface PlannedReceipt {
  title: string;
  lines: PlannedLine[];
  totalKop: Kop;
  tenders: Tender[];
}

export interface PaymentPlan {
  receipts: PlannedReceipt[];
  paidKop: Kop;
  dueKop: Kop;
  creditKop: Kop;
  /** Переплата сверх долга: уходит в аванс только по явному решению кассира. */
  overpayKop: Kop;
}

/** Порядок, в котором способы оплаты расходуются по чекам: сначала аванс и банк, наличные последними. */
const TENDER_ORDER: TenderKind[] = ['advance', 'card', 'sbp', 'cash'];

/**
 * Разносит оплату по строкам. Порядок: сначала услуги сегодняшнего визита, затем старый долг.
 * Это допущение фронтенда: порядок разнесения должен утвердить бухгалтер (открытый вопрос БА-3).
 */
export function planPayment(lines: ChargeLine[], tenders: Tender[]): PaymentPlan {
  const advanceKop = tenders.filter((t) => t.kind === 'advance').reduce((s, t) => s + t.amountKop, 0);
  const moneyKop = tenders.filter((t) => t.kind !== 'advance').reduce((s, t) => s + t.amountKop, 0);
  const dueKop = lines.reduce((s, l) => s + l.dueKop, 0);

  // Аванс зачитывается только в услуги, оказанные сегодня: долг авансом не гасится без решения бухгалтера.
  let advanceLeft = advanceKop;
  let moneyLeft = moneyKop;
  const ordered = [...lines.filter((l) => l.today), ...lines.filter((l) => !l.today)];

  const planned = ordered.map((l) => {
    const fromAdvance = l.today ? Math.min(advanceLeft, l.dueKop) : 0;
    advanceLeft -= fromAdvance;
    const fromMoney = Math.min(moneyLeft, l.dueKop - fromAdvance);
    moneyLeft -= fromMoney;
    const paid = fromAdvance + fromMoney;
    return { line: l, paid, fromAdvance };
  });

  const todayLines: PlannedLine[] = planned
    .filter((p) => p.line.today)
    .map(({ line, paid, fromAdvance }) => ({
      id: line.id,
      name: line.name,
      amountKop: line.dueKop,
      paidKop: paid,
      creditKop: line.dueKop - paid,
      attribute:
        paid === line.dueKop
          ? fromAdvance > 0
            ? 'Полный расчёт, зачёт предоплаты'
            : 'Полный расчёт'
          : paid > 0
            ? 'Частичный расчёт и кредит'
            : 'Передача в кредит',
    }));

  const debtLines: PlannedLine[] = planned
    .filter((p) => !p.line.today && p.paid > 0)
    .map(({ line, paid }) => ({
      id: line.id,
      name: line.name,
      amountKop: paid,
      paidKop: paid,
      creditKop: 0,
      attribute: 'Оплата кредита',
    }));

  const take = takeFrom(tenders);
  const receipts: PlannedReceipt[] = [];
  if (todayLines.length > 0) {
    const paid = todayLines.reduce((s, l) => s + l.paidKop, 0);
    receipts.push({
      title: 'Приход за услуги визита',
      lines: todayLines,
      totalKop: todayLines.reduce((s, l) => s + l.amountKop, 0),
      tenders: take(paid),
    });
  }
  if (debtLines.length > 0) {
    const paid = debtLines.reduce((s, l) => s + l.paidKop, 0);
    receipts.push({ title: 'Приход в погашение долга', lines: debtLines, totalKop: paid, tenders: take(paid) });
  }

  const paidKop = planned.reduce((s, p) => s + p.paid, 0);
  return {
    receipts,
    paidKop,
    dueKop,
    creditKop: dueKop - paidKop,
    // Аванс сверх услуг визита — тоже излишек: сервер такую оплату не проведёт.
    overpayKop: moneyLeft + advanceLeft,
  };
}

/** Берёт сумму из способов по порядку, каждый раз продолжая с остатка. */
export function takeFrom(tenders: Tender[]): (amountKop: Kop) => Tender[] {
  const pool = TENDER_ORDER.map((kind) => ({ kind, left: tenders.filter((t) => t.kind === kind).reduce((s, t) => s + t.amountKop, 0) }));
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

/** Сдача с наличных: получено минус наличные к оплате. */
export function changeKop(cashDueKop: Kop, cashReceivedKop: Kop): Kop {
  return Math.max(0, cashReceivedKop - cashDueKop);
}

/** Скидка по строкам: до рубля в пользу пациента, но не больше предела на визит. Возвращает размер скидки. */
export function discountOf(amountsKop: Kop[], percent: number, maxKop?: Kop | null): Kop[] {
  let left = maxKop ?? Number.MAX_SAFE_INTEGER;
  return amountsKop.map((amount) => {
    const d = Math.min(amount, left, Math.ceil((amount * percent) / 100 / 100) * 100);
    left -= d;
    return d;
  });
}
