import type { PlanItem, TreatmentPlan } from './types';

/**
 * ПЛН-06: позицию плана можно оказать, только если пациент её согласовал:
 * план подписан, и позиция не добавлена после подписи (иначе ждёт подписи изменения).
 * Экстренный приём без согласия (ч. 9 ст. 20 323-ФЗ) — исключение, его проверяет вызывающий.
 */
export const isItemAgreed = (plan: Pick<TreatmentPlan, 'agreedAt'>, item: Pick<PlanItem, 'pendingSince'>) => Boolean(plan.agreedAt) && !item.pendingSince;

/** Есть ли в плане позиции, ждущие подписи пациента (новый план или изменение). */
export const hasUnsigned = (plan: TreatmentPlan) => !plan.agreedAt || plan.items.some((i) => i.pendingSince);

/** Зубы, по которым в плане есть невыполненные позиции: подсвечиваются на формуле. */
export const plannedTeeth = (plan: TreatmentPlan | undefined): number[] =>
  [...new Set((plan?.items ?? []).filter((i) => i.state !== 'done').flatMap((i) => i.tooth.split(/[^0-9]+/).map(Number)).filter((n) => n >= 11 && n <= 48))];
