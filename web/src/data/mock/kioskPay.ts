import { type KioskBank, type KioskBill, type KioskPayInput, type KioskPayOutcome, kioskTotal } from '../../domain/kiosk';
import type { Kop, Patient } from '../../domain/types';
import type { Tender } from '../../domain/fiscal';
import { ApiError } from '../contract';

/** Один визит в счёте. Чек пробивается на каждый визит отдельно, старый долг идёт с последним. */
export interface KioskBillItem {
  appointmentId: string;
  visitKop: Kop;
  discountKop: Kop;
  discountId?: string;
  discountPending: boolean;
  debtKop: Kop;
}

export interface KioskDoubt {
  id: string;
  patientName: string;
  amountKop: Kop;
  method: 'card' | 'sbp';
}
export interface KioskCashbox {
  online: boolean;
  receipts: number;
  card: Kop;
  sbp: Kop;
  /** Банк не ответил: деньги могли списаться. */
  doubts: KioskDoubt[];
}

interface Deps {
  /** Что платить пациенту: закрытые сегодня визиты и старый долг. */
  itemsOf: (patientId: string) => KioskBillItem[];
  charge: (item: KioskBillItem, tenders: Tender[]) => void;
  /** Визиты, по которым киоск проводит или проверяет оплату: в кассе их трогать нельзя. */
  held: Set<string>;
  cashWanted: Set<string>;
  patientById: (id: string) => Patient;
  initials: (p: Patient) => string;
  nextId: (prefix: string) => string;
  audit: (action: string, details: string) => void;
}

const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((n, x) => n + f(x), 0);

/** Оплата в киоске: свой терминал и своя касса, отдельная от кассы ассистента. */
export function createKioskPay({ itemsOf, charge, held, cashWanted, patientById, initials, nextId, audit }: Deps) {
  const demo = { bank: 'ok' as KioskBank, waitMs: 3000 };
  const taken = { card: 0, sbp: 0, receipts: 0 };
  const doubts: (KioskDoubt & { patientId: string; input: KioskPayInput; ids: string[] })[] = [];
  let cancel: (() => void) | undefined;

  const billOf = (patientId: string): KioskBill | null => {
    const items = itemsOf(patientId);
    if (items.length === 0) return null;
    const visitKop = sum(items, (i) => i.visitKop);
    const discountKop = sum(items, (i) => i.discountKop);
    return {
      visitKop,
      discountKop,
      discountPending: items.some((i) => i.discountPending),
      advanceKop: Math.min(patientById(patientId).advanceKop, visitKop - discountKop),
      debtKop: sum(items, (i) => i.debtKop),
      online: demo.bank !== 'no_register',
    };
  };

  /** Записывает уже полученные деньги: по чеку на визит, аванс сначала. */
  const record = (patientId: string, { method, withDebt }: KioskPayInput) => {
    let advance = billOf(patientId)?.advanceKop ?? 0;
    for (const item of itemsOf(patientId)) {
      const visit = item.visitKop - item.discountKop;
      const fromAdvance = Math.min(advance, visit);
      advance -= fromAdvance;
      const money = visit - fromAdvance + (withDebt ? item.debtKop : 0);
      const tenders: Tender[] = [];
      if (fromAdvance > 0) tenders.push({ kind: 'advance', amountKop: fromAdvance });
      if (money > 0 && method !== 'advance') tenders.push({ kind: method, amountKop: money });
      if (tenders.length === 0) continue;
      charge(item, tenders);
      cashWanted.delete(item.appointmentId);
      taken.receipts += 1;
      if (method !== 'advance') taken[method] += money;
    }
  };

  const bank = () =>
    new Promise<KioskPayOutcome['result']>((resolve) => {
      const t = setTimeout(() => resolve(demo.bank === 'declined' ? 'declined' : demo.bank === 'lost' ? 'unknown' : 'paid'), demo.waitMs);
      cancel = () => {
        clearTimeout(t);
        resolve('cancelled');
      };
    }).finally(() => {
      cancel = undefined;
    });

  const release = (ids: string[]) => ids.forEach((id) => held.delete(id));

  return {
    billOf,
    checking: (patientId: string) => doubts.some((d) => d.patientId === patientId),

    async pay(patientId: string, input: KioskPayInput): Promise<KioskPayOutcome> {
      const bill = billOf(patientId);
      const amountKop = bill ? kioskTotal(bill, input.withDebt) : 0;
      if (!bill || amountKop !== input.expectedKop) throw new ApiError('DUE_CHANGED', 'Сумма к оплате изменилась. Деньги не списаны. Начните сначала.');
      if (!bill.online) throw new ApiError('KKT_OFFLINE', 'Киоск сейчас не может пробить чек. Деньги не списаны. Оплату примет ассистент.');
      if (amountKop > 0 === (input.method === 'advance')) throw new ApiError('VALIDATION', 'Выберите способ оплаты.');
      const ids = itemsOf(patientId).map((i) => i.appointmentId);
      if (ids.some((id) => held.has(id))) throw new ApiError('INVALID_STATUS', 'Оплата этого приёма уже проводится. Подождите минуту.');
      // До ответа банка визит закреплён за киоском: иначе ассистент примет наличные за то же самое.
      for (const id of ids) held.add(id);
      const result = input.method === 'advance' ? 'paid' : await bank();
      if (result === 'unknown' && input.method !== 'advance') {
        doubts.push({ id: nextId('kd'), patientId, patientName: initials(patientById(patientId)), amountKop, method: input.method, input, ids });
        audit('kiosk.payment_unknown', `банк не ответил, сумма под проверкой, визиты ${ids.join(', ')}`);
        return { result };
      }
      if (result === 'paid') record(patientId, input);
      release(ids);
      return result === 'paid' ? { result, receipt: demo.bank === 'no_receipt' ? 'later' : 'done' } : { result };
    },
    cancel: () => cancel?.(),

    wantCash(patientId: string) {
      for (const i of itemsOf(patientId)) cashWanted.add(i.appointmentId);
      audit('kiosk.cash', 'пациент платит наличными');
    },

    cashbox: (): KioskCashbox => ({ online: demo.bank !== 'no_register', ...taken, doubts: doubts.map(({ patientId: _, input: __, ids: ___, ...d }) => d) }),
    /** Сотрудник сверился с терминалом или банком. */
    resolve(id: string, paid: boolean) {
      const n = doubts.findIndex((d) => d.id === id);
      const d = doubts[n];
      if (!d) throw new ApiError('NOT_FOUND', 'Эту оплату уже проверили. Обновите экран.');
      if (paid) record(d.patientId, d.input);
      doubts.splice(n, 1);
      release(d.ids);
      audit('kiosk.payment_checked', paid ? 'деньги пришли, чек пробит' : 'деньги не списаны, можно платить снова');
    },
    setDemo: (next: Partial<typeof demo>) => void Object.assign(demo, next),
    /** Деньги приняты, а касса киоска замолчала. */
    receiptLost: () => demo.bank === 'no_receipt',
  };
}
