import type { IdsKind, Service } from './types';

/** Раздел для услуг без категории (старые позиции прейскуранта). */
export const OTHER_CATEGORY = 'Отдельные услуги';

/** Прейскурант по разделам в порядке первого появления: для optgroup в выборе услуги. Архивные не предлагаются. */
export function groupByCategory(services: Service[]): [string, Service[]][] {
  const groups = new Map<string, Service[]>();
  for (const svc of services) {
    if (svc.archived) continue;
    const key = svc.category ?? OTHER_CATEGORY;
    const list = groups.get(key);
    if (list) list.push(svc);
    else groups.set(key, [svc]);
  }
  return [...groups];
}

/** Составная услуга «под ключ»: у неё есть состав для раскрытия и печати. */
export function isComposite(svc: Pick<Service, 'includes'>): boolean {
  return (svc.includes?.length ?? 0) > 0;
}

/** Состав для печати одной строкой (для документов, где нет места под список). */
export function includesText(includes: string[] | undefined): string {
  return (includes ?? []).join('; ');
}

const KIND_SPECIALTY: Partial<Record<IdsKind, string>> = { therapy: 'терапевт', endo: 'терапевт', ortho: 'ортопед', surgery: 'хирург' };

/** Специализация, к которой обычно записывают на услугу. Гигиену проводит любой врач. Это подсказка: оператор может выбрать другую. */
export const specialtyFor = (s: Service): string => s.specialty ?? KIND_SPECIALTY[s.idsKind] ?? '';
