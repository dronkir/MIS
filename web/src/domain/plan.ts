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

/**
 * Этап, который система создаёт сама вместе с новым планом: у каждой позиции должен быть этап.
 * Пока он один, врач его не вводил и на экране он только сбивает, поэтому заголовок не показываем.
 */
export const FIRST_STAGE = 'Этап 1';
export const stagesHidden = (plan: Pick<TreatmentPlan, 'stages'>) => plan.stages.length === 1 && plan.stages[0] === FIRST_STAGE;

/** Зубы строкой, как в смете: «36, 37». */
export const teethText = (teeth: number[]) => [...teeth].sort((a, b) => a - b).join(', ');

export const toggleTooth = (teeth: number[], n: number) => (teeth.includes(n) ? teeth.filter((x) => x !== n) : [...teeth, n]);

/** Из плана убирают только то, что пациент ещё не подписал. */
export const canRemoveItem = (plan: Pick<TreatmentPlan, 'agreedAt'>, item: PlanItem) => item.state === 'planned' && !isItemAgreed(plan, item);
