import type { Iso, Kop } from './types';

/**
 * Управленческий учёт денег (ФИН-01…04). Доступ только у управляющей.
 * Это не бухгалтерия и не касса: оплату пациента по-прежнему проводит экран «Оплата».
 */

/** transit — деньги по картам и СБП, которые банк ещё не зачислил на расчётный счёт. */
export type AccountKind = 'cash' | 'transit' | 'bank';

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
 * Первый день, на конец которого остаток счёта отрицательный. Проверяем каждый день, а не только итог:
 * иначе списание задним числом «съест» деньги, которых на счёте тогда ещё не было.
 */
export function firstNegativeDay(ops: FinOperation[], accountId: string): string | null {
  const byDay = new Map<string, Kop>();
  for (const o of ops) {
    const e = effectOn(o, accountId);
    if (e !== 0) byDay.set(o.date, (byDay.get(o.date) ?? 0) + e);
  }
  let sum = 0;
  for (const day of [...byDay.keys()].sort()) {
    sum += byDay.get(day)!;
    if (sum < 0) return day;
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
