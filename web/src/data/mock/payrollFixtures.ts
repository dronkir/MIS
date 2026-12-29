/**
 * Демо-схемы зарплаты. ВСЕ СУММЫ И ПРОЦЕНТЫ УСЛОВНЫЕ: настоящих условий клиника ещё не дала (23.12.2026).
 * Подобраны так, чтобы на экране встретился каждый вид правила.
 */
import type { PayScheme, PaySchemeVersion, PayTarget } from '../../domain/payroll';

const rub = (n: number) => n * 100;
export const PAYROLL_START = '2027-01';
const DEMO_AUTHOR = 'Условные данные демо';

/** Ступени, показатели и минимум первого месяца. Сумма в час у каждой специализации своя. */
const doctor = (hourRub: number): PayScheme => ({
  rules: [
    {
      kind: 'percent',
      scope: 'own',
      money: 'rendered',
      percent: 10,
      steps: [
        { fromKop: rub(200_000), percent: 12 },
        { fromKop: rub(400_000), percent: 15 },
      ],
      kpi: {
        red: 0.7,
        yellow: 0.85,
        items: [
          { metric: 'conversion', weight: 1, redBelow: 0.2, greenFrom: 0.5 },
          { metric: 'redirect', weight: 1, redBelow: 0.1, greenFrom: 0.3 },
          { metric: 'timing', weight: 1, redBelow: 0.7, greenFrom: 0.9 },
          { metric: 'hour', weight: 1, redBelow: rub(hourRub / 2), greenFrom: rub(hourRub) },
        ],
      },
    },
  ],
  guaranteeKop: rub(50_000),
  guaranteeFirstMonth: true,
});

const schemes: Record<PayTarget, PayScheme> = {
  'position:doctor:терапевт': doctor(6_000),
  'position:doctor:хирург': doctor(8_000),
  'position:doctor:ортопед': doctor(10_000),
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
