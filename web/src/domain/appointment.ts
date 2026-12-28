import { clinicParts } from './time';
import type { Appointment, AppointmentStatus, Permission, RenderedService } from './types';

/** Названия статусов по РАС-05. «Оплачен / не оплачен» — не статус визита, а признак оплаты. */
export const STATUS_LABEL: Record<AppointmentStatus, string> = {
  booked: 'Записан',
  confirmed: 'Подтвердил',
  arrived: 'Пришёл',
  in_chair: 'В кресле',
  completed: 'Завершён',
  no_show: 'Не пришёл',
  cancelled: 'Отменён',
};

export const STATUS_ORDER: AppointmentStatus[] = [
  'booked',
  'confirmed',
  'arrived',
  'in_chair',
  'completed',
  'no_show',
  'cancelled',
];

/** Статусы, которые освобождают слот (как в EXCLUDE-ограничении БД). */
export const FREEING_STATUSES: AppointmentStatus[] = ['cancelled', 'no_show'];

export function holdsSlot(a: Appointment): boolean {
  return !FREEING_STATUSES.includes(a.status);
}

export type PaymentState = 'none' | 'unpaid' | 'partial' | 'paid' | 'credited';

/** Цена оказанной услуги с учётом скидки и возврата. */
export const amountOf = (r: Pick<RenderedService, 'priceKop' | 'qty' | 'discountKop'>) => r.priceKop * r.qty - (r.discountKop ?? 0);

export function paymentState(services: RenderedService[]): PaymentState {
  if (services.length === 0) return 'none';
  const total = services.reduce((s, x) => s + amountOf(x), 0);
  const paid = services.reduce((s, x) => s + x.paidKop, 0);
  if (total === 0 || paid >= total) return 'paid';
  if (services.some((x) => x.creditedAt)) return 'credited';
  return paid > 0 ? 'partial' : 'unpaid';
}

export const PAYMENT_LABEL: Record<PaymentState, string> = {
  none: '',
  unpaid: 'Не оплачен',
  partial: 'Оплачен частично',
  paid: 'Оплачен',
  credited: 'Переведён в долг',
};

/**
 * Переходы статусов и право, которое на них нужно (РАС-05 + правки ТЗ после ревью):
 * «Пришёл» и «Не пришёл» ставит администратор (оператор КЦ пациента не видит), «В кресле» — врач
 * кнопкой «Начать приём», «Завершён» — закрытием приёма.
 */
export const TRANSITIONS: Partial<Record<AppointmentStatus, { to: AppointmentStatus; permission: Permission }[]>> = {
  booked: [
    { to: 'confirmed', permission: 'appointment.manage' },
    { to: 'arrived', permission: 'appointment.arrive' },
    { to: 'no_show', permission: 'appointment.arrive' },
    { to: 'cancelled', permission: 'appointment.manage' },
  ],
  confirmed: [
    // Снять ошибочную отметку «Подтвердил».
    { to: 'booked', permission: 'appointment.manage' },
    { to: 'arrived', permission: 'appointment.arrive' },
    { to: 'no_show', permission: 'appointment.arrive' },
    { to: 'cancelled', permission: 'appointment.manage' },
  ],
  arrived: [
    { to: 'in_chair', permission: 'appointment.start' },
    // Отметили не того пациента: canUndoArrival.
    { to: 'booked', permission: 'appointment.arrive' },
  ],
  no_show: [{ to: 'booked', permission: 'appointment.arrive' }],
  in_chair: [{ to: 'completed', permission: 'encounter.edit' }],
};

/** Перенести можно только визит, который ещё не начался и не закрыт. */
export const MOVABLE_STATUSES: AppointmentStatus[] = ['booked', 'confirmed'];

/** Подтверждение имеет смысл только до начала визита: дальше решают «Пришёл» и «Не пришёл». */
export function canChangeConfirmation(a: Pick<Appointment, 'status' | 'start'>, now: string, can: (p: Permission) => boolean): boolean {
  return MOVABLE_STATUSES.includes(a.status) && new Date(a.start) > new Date(now) && (canTransition(a.status, 'confirmed', can) || canTransition(a.status, 'booked', can));
}

/** Ошибочную отметку можно вернуть, пока приём не начат и только в день визита: дальше на неё опираются отчёты. */
export const UNDOABLE_STATUSES: AppointmentStatus[] = ['arrived', 'no_show'];
export function canUndoArrival(a: Pick<Appointment, 'status' | 'start'>, today: string, can: (p: Permission) => boolean): boolean {
  return UNDOABLE_STATUSES.includes(a.status) && clinicParts(a.start).date === today && canTransition(a.status, 'booked', can);
}

/**
 * Пригласить пациента в кабинет через табло в холле: администратор или лечащий врач визита.
 * Без договора и согласия на ПДн врач всё равно не начнёт приём, поэтому сначала оформление у администратора.
 */
export function canInvite(
  a: Pick<Appointment, 'status' | 'start' | 'doctorId'> & { adminDocsReady: boolean },
  today: string,
  can: (p: Permission) => boolean,
  viewerDoctorId?: string,
): boolean {
  const allowed = can('appointment.arrive') || (can('appointment.start') && viewerDoctorId === a.doctorId);
  return allowed && a.status === 'arrived' && a.adminDocsReady && clinicParts(a.start).date === today;
}

export function canTransition(from: AppointmentStatus, to: AppointmentStatus, can: (p: Permission) => boolean): boolean {
  return (TRANSITIONS[from] ?? []).some((t) => t.to === to && can(t.permission));
}
