/**
 * Демо-схемы зарплаты. ВСЕ СУММЫ И ПРОЦЕНТЫ УСЛОВНЫЕ: настоящих условий клиника ещё не дала (23.12.2026).
 * Подобраны так, чтобы на экране встретился каждый вид правила.
 */
import type { PayScheme, PaySchemeVersion, PayTarget } from '../../domain/payroll';

const rub = (n: number) => n * 100;
export const PAYROLL_START = '2027-01';
const DEMO_AUTHOR = 'Условные данные демо';

const schemes: Record<PayTarget, PayScheme> = {
  'position:doctor': { rules: [{ kind: 'percent', scope: 'own', money: 'paid', percent: 25, byDirection: { implant: 15, ortho: 20 }, minusLab: true }], guaranteeKop: rub(60_000) },
  'position:assistant': {
    rules: [
      { kind: 'shift', rateKop: rub(2_500), per: 'shift' },
      { kind: 'percent', scope: 'assisted', money: 'rendered', percent: 1 },
    ],
  },
  'position:admin': {
    rules: [
      { kind: 'shift', rateKop: rub(2_500), per: 'shift' },
      { kind: 'bonus', scope: 'clinic', fromKop: rub(2_000_000), amountKop: rub(10_000) },
    ],
  },
  'position:operator': {
    rules: [
      { kind: 'hour', rateKop: rub(300) },
      { kind: 'visit', scope: 'booked', rateKop: rub(200), firstOnly: true },
    ],
  },
  'position:manager': {
    rules: [
      { kind: 'salary', amountKop: rub(100_000) },
      { kind: 'percent', scope: 'clinic', money: 'paid', percent: 1 },
    ],
  },
  'position:other:Санитарка': { rules: [{ kind: 'shift', rateKop: rub(1_500), per: 'day' }] },
  'position:other:Бухгалтер': { rules: [], unpaid: true },
  'position:other:Руководитель': { rules: [], unpaid: true },
  'employee:d-belov': { rules: [{ kind: 'percent', scope: 'own', money: 'paid', percent: 30, minusLab: true }], guaranteeKop: rub(80_000) },
};

export const paySchemes = (): Map<PayTarget, PaySchemeVersion[]> =>
  new Map(Object.entries(schemes).map(([target, scheme]) => [target as PayTarget, [{ from: PAYROLL_START, scheme, who: DEMO_AUTHOR }]]));
