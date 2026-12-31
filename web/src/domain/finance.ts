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

/** Деньги идут не поставщику: сотрудникам, в налоговую, собственнику или банку. */
export const NO_SUPPLIER_CATEGORIES = ['Зарплата', 'Налоги и взносы', FEE_CATEGORY, 'Выплата собственнику'];
/** От кого обычно приходят деньги по статье. */
export const SUPPLIER_REFUND_CATEGORY = 'Возврат от поставщика';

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
  /** Поступление от пациента, внесённое вручную. */
  patientId?: string;
  comment?: string;
  /** Оплата конкретной поставки материалов. */
  supplyId?: string;
  /** Комиссия банка, удержанная при этом перемещении: отменяется вместе с ним. */
  transferId?: string;
  /** Только у оплат пациентов: сколько из суммы внесено авансом. */
  advanceKop?: Kop;
  /** Только у оплат пациентов: касса, где пробиты чеки. */
  registerName?: string;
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

/** Наличные лежат в кассах и сейфе, остальное — безнал. */
export const isCash = (kind: AccountKind): boolean => kind === 'till' || kind === 'cash';

export interface Flow {
  incomeKop: Kop;
  expenseKop: Kop;
}
/** Поступления и списания отдельно по наличным и безналу. Перемещения не входят: деньги остались у клиники. */
export function flowByMoney(ops: FinOperation[], accounts: FinAccount[]): { cash: Flow; cashless: Flow } {
  const cashIds = new Set(accounts.filter((a) => isCash(a.kind)).map((a) => a.id));
  const of = (cash: boolean): Flow => {
    const { incomeKop, expenseKop } = periodTotals(ops.filter((o) => cashIds.has(o.accountId) === cash));
    return { incomeKop, expenseKop };
  };
  return { cash: of(true), cashless: of(false) };
}

const TILL_PREFIX = 'Касса: ';
/** Кассы, которых касается операция. У оплаты картой счёт общий, поэтому касса записана в самой операции. */
export function registersOf(op: FinOperation, accounts: FinAccount[]): string[] {
  if (op.registerName) return [op.registerName];
  return [op.accountId, op.toAccountId].flatMap((id) => {
    const a = accounts.find((x) => x.id === id);
    return a?.kind === 'till' ? [a.name.replace(TILL_PREFIX, '')] : [];
  });
}
/** Все кассы клиники: у каждой кассы кабинета свой счёт, у киоска счёта нет. */
export const registerNames = (ops: FinOperation[], accounts: FinAccount[]): string[] => {
  const tills = accounts.filter((a) => a.kind === 'till').map((a) => a.name.replace(TILL_PREFIX, ''));
  return [...new Set([...tills, ...ops.flatMap((o) => o.registerName ?? []).sort()])];
};
