import type { Iso, Kop } from './types';

/**
 * Управленческий учёт денег (ФИН-01…04). Доступ только у управляющей.
 * Это не бухгалтерия и не касса: оплату пациента по-прежнему проводит экран «Оплата».
 */

/** till — касса кабинета, у каждой свой счёт; transit — деньги по картам и СБП, которые банк ещё не зачислил на расчётный счёт. */
export type AccountKind = 'till' | 'cash' | 'transit' | 'bank';

export interface FinAccount {
  id: string;
  name: string;
  kind: AccountKind;
}

export type FinKind = 'income' | 'expense' | 'transfer';

export const INCOME_CATEGORIES = ['Взнос собственника', 'Заём или кредит', 'Возврат от поставщика', 'Прочее'];
export const MATERIALS_CATEGORY = 'Материалы';
export const FEE_CATEGORY = 'Комиссия банка';
export const PATIENT_CATEGORY = 'Оплаты пациентов';
/** Доля расходов управляющей компании, которую платит клиника. */
export const HOLDING_CATEGORY = 'Холдинг';
/** Вложения в развитие (новая установка, ремонт под кабинет). В расходы на работу клиники не входят: иначе месяц покупки выглядел бы убыточным. */
export const INVESTMENT_CATEGORY = 'Инвестиционные расходы';
export const EXPENSE_CATEGORIES = [
  MATERIALS_CATEGORY,
  'Лаборатория',
  'Аренда и коммунальные',
  'Зарплата',
  'Налоги и взносы',
  'Оборудование и ремонт',
  'Реклама',
  'Связь и программы',
  FEE_CATEGORY,
  HOLDING_CATEGORY,
  INVESTMENT_CATEGORY,
  'Выплата собственнику',
  'Прочее',
];

export interface FinOperation {
  id: string;
  number: string;
  kind: FinKind;
  date: string; // YYYY-MM-DD
  accountId: string;
  /** Только для перемещения: счёт, на который пришли деньги. */
  toAccountId?: string;
  amountKop: Kop;
  category?: string;
  counterparty?: string;
  comment?: string;
  /** Оплата конкретной поставки материалов. */
  supplyId?: string;
  /** Комиссия банка, удержанная при этом перемещении: отменяется вместе с ним. */
  transferId?: string;
  /** Только у оплат пациентов: сколько из суммы внесено авансом. */
  advanceKop?: Kop;
  /** Собрана системой из чеков пациентов: править и отменять нельзя. */
  auto?: boolean;
  createdBy: string;
  createdAt: Iso;
  cancelled?: { at: Iso; by: string; reason: string };
}

/** Как операция меняет остаток счёта. Отменённые операции остаток не меняют. */
export function effectOn(op: FinOperation, accountId: string): Kop {
  if (op.cancelled) return 0;
  let n = 0;
  if (op.accountId === accountId) n += op.kind === 'income' ? op.amountKop : -op.amountKop;
  if (op.kind === 'transfer' && op.toAccountId === accountId) n += op.amountKop;
  return n;
}

export const balanceOf = (ops: FinOperation[], accountId: string): Kop => ops.reduce((n, o) => n + effectOn(o, accountId), 0);

/**
 * Первый день, на конец которого остаток счёта уходит в минус. Проверяем каждый день, а не только итог:
 * иначе списание задним числом «съест» деньги, которых на счёте тогда ещё не было.
 *
 * before — операции до изменения. Минус, который был и без него (наличные вернули пациенту, а в кассу их
 * ещё не внесли), не мешает операциям, которые его не увеличивают. Сервер: finance/balance.ts.
 */
export function firstNegativeDay(ops: FinOperation[], accountId: string, before: FinOperation[] = []): string | null {
  const byDay = (list: FinOperation[]) => {
    const m = new Map<string, Kop>();
    for (const o of list) m.set(o.date, (m.get(o.date) ?? 0) + effectOn(o, accountId));
    return m;
  };
  const [now, was] = [byDay(ops), byDay(before)];
  let sum = 0;
  let sumBefore = 0;
  for (const day of [...new Set([...now.keys(), ...was.keys()])].sort()) {
    sum += now.get(day) ?? 0;
    sumBefore += was.get(day) ?? 0;
    if (sum < 0 && sum < sumBefore) return day;
  }
  return null;
}

/** Итоги периода. Перемещения между своими счетами — не доход и не расход, поэтому сюда не входят. */
export function periodTotals(ops: FinOperation[]): { incomeKop: Kop; patientsKop: Kop; expenseKop: Kop } {
  const live = ops.filter((o) => !o.cancelled);
  const sum = (list: FinOperation[]) => list.reduce((n, o) => n + o.amountKop, 0);
  return {
    incomeKop: sum(live.filter((o) => o.kind === 'income')),
    patientsKop: sum(live.filter((o) => o.kind === 'income' && o.category === PATIENT_CATEGORY)),
    expenseKop: sum(live.filter((o) => o.kind === 'expense')),
  };
}
