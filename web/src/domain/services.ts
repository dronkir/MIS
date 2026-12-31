import type { Employee, IdsKind, Service } from './types';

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

/** Оказывает ли врач услугу. Пока перечень не ведётся (сервер его ещё не отдаёт), решает специализация. */
export function provides(doctor: Pick<Employee, 'specialty' | 'serviceIds'>, service: Service): boolean {
  if (doctor.serviceIds) return doctor.serviceIds.includes(service.id);
  return !specialtyFor(service) || specialtyFor(service) === doctor.specialty;
}

/** Работающие врачи, которые оказывают услугу. */
export const providersOf = (service: Service, doctors: Employee[]): Employee[] => doctors.filter((d) => !d.dismissed && provides(d, service));

/** Чем ограничить поиск свободного времени под услугу. */
export function slotFilter(services: Service[], doctors: Employee[]): { serviceIds?: string[]; specialty?: string } {
  if (services.length === 0) return {};
  return doctors.some((d) => d.serviceIds) ? { serviceIds: services.map((x) => x.id) } : { specialty: specialtyFor(services[0]) || undefined };
}

/** Визит без известной услуги ищем и записываем на час. */
export const DEFAULT_VISIT_MIN = 60;
const VISIT_STEP = 5;
const MAX_VISIT_MIN = 480;

/**
 * Предел длительности визита (решение 28.12): по умолчанию столько, сколько в прейскуранте, короче можно, длиннее нет.
 * undefined — предела нет: услуга не выбрана или делается внутри визита. При переносе уже назначенное время не урезаем.
 */
export function visitLimit(serviceIds: string[], services: Pick<Service, 'id' | 'durationMin'>[], currentMin = 0): number | undefined {
  const total = serviceIds.reduce((n, id) => n + (services.find((x) => x.id === id)?.durationMin ?? 0), 0);
  return total > 0 ? Math.max(total, currentMin) : undefined;
}

export function visitLengthProblem(minutes: number, limit: number = MAX_VISIT_MIN): string | undefined {
  if (!Number.isInteger(minutes) || minutes < VISIT_STEP || minutes % VISIT_STEP !== 0) return `Длительность: от ${VISIT_STEP} минут, шаг ${VISIT_STEP}.`;
  return minutes > limit ? `Не дольше ${limit} мин: больше услуга в прейскуранте не занимает.` : undefined;
}
