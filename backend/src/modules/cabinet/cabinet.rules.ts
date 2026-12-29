import type { PatientChannel } from '../auth/actor';
import type { PatientVisit } from '../schedule/visits.reader';
import type { FreeDayDto } from '../schedule/schedule.dto';

/**
 * Правила кабинета пациента (ЛК, подтверждены клиникой 28.12.2026). Те же, что в демо (web/src/domain/cabinet.ts):
 * совпадение проверяет test/cabinet-match-web.test.ts.
 */
export const BOOK_LEAD_MIN = 120;
export const MOVE_LEAD_MIN = 240;
export const CONFIRM_WINDOW_MIN = 24 * 60;
export const HORIZON_DAYS = 30;
export const MAX_UPCOMING = 2;
export const COMPLAINT_MAX = 300;

/** Вход: пределы защищают от подбора кода и от рассылки SMS за счёт клиники. */
export const CODE_TTL_MIN = 5;
export const CODE_ATTEMPTS = 5;
export const RESEND_SEC = 60;
export const CODES_PER_PHONE_HOUR = 5;
export const CODES_PER_PHONE_DAY = 10;
/** Мобильный оператор выпускает в сеть многих абонентов с одного адреса, поэтому предел с запасом. */
export const CODES_PER_IP_HOUR = 20;
export const CODES_PER_CLINIC_DAY = 300;
export const IDENTIFY_PER_SESSION = 5;
export const IDENTIFY_PER_PHONE_DAY = 10;
export const NEW_PEOPLE_PER_PHONE_DAY = 5;
/**
 * На сайте сеанс короткий: компьютер может быть общим. Приложение стоит на личном телефоне и закрыто ПИН-кодом,
 * а к стоматологу ходят раз в несколько месяцев: с коротким сеансом каждый вход стоил бы клинике SMS.
 */
export const SESSION: Record<PatientChannel, { idleMin: number; maxHours: number }> = {
  site: { idleMin: 30, maxHours: 12 },
  mobile: { idleMin: 90 * 24 * 60, maxHours: 365 * 24 },
};

export interface OfferRule {
  code: string;
  title: string;
  hint: string;
  urgent?: boolean;
  /** Кто принимает. Лечение по плану с сайта не записывается: его срок назначает врач. */
  specialties: string[];
}
export const OFFERS: OfferRule[] = [
  { code: 'pain', title: 'Болит зуб', hint: 'Осмотр врача в ближайшее свободное время', urgent: true, specialties: ['терапевт', 'хирург'] },
  { code: 'therapist', title: 'Консультация терапевта', hint: 'Осмотр и план лечения. Если вы у нас впервые, начните с неё', specialties: ['терапевт'] },
  { code: 'hygiene', title: 'Профессиональная чистка', hint: 'Снятие камня и налёта', specialties: ['терапевт', 'гигиенист'] },
  { code: 'surgeon', title: 'Консультация хирурга', hint: 'Удаление зубов, имплантация', specialties: ['хирург'] },
  { code: 'ortho', title: 'Консультация ортопеда', hint: 'Коронки, протезы, виниры', specialties: ['ортопед'] },
];

export const VISIT_STATES = ['booked', 'confirmed', 'cancel_requested', 'in_clinic', 'completed', 'missed', 'cancelled'] as const;
export type VisitState = (typeof VISIT_STATES)[number];
const STATE: Record<PatientVisit['status'], VisitState> = {
  booked: 'booked',
  confirmed: 'confirmed',
  arrived: 'in_clinic',
  in_chair: 'in_clinic',
  completed: 'completed',
  no_show: 'missed',
  cancelled: 'cancelled',
};

type Timed = Pick<PatientVisit, 'status' | 'start' | 'end'>;
export const holdsSlot = (a: Pick<PatientVisit, 'status'>) => a.status !== 'cancelled' && a.status !== 'no_show';
export const isUpcoming = (a: Timed, now: number) => holdsSlot(a) && a.status !== 'completed' && a.end.getTime() > now;

/** Что пациент видит о своём визите и что может с ним сделать. */
export function visitView(a: PatientVisit, now: number) {
  const left = (a.start.getTime() - now) / 60_000;
  const open = (a.status === 'booked' || a.status === 'confirmed') && left > 0;
  const asked = open && a.cancelRequested;
  return {
    id: a.id,
    start: a.start.toISOString(),
    end: a.end.toISOString(),
    // Название прошедшего приёма врач пишет для себя.
    title: isUpcoming(a, now) ? a.title : 'Приём',
    doctorId: a.doctorId,
    state: asked ? ('cancel_requested' as const) : STATE[a.status],
    canConfirm: open && (asked || (a.status === 'booked' && left <= CONFIRM_WINDOW_MIN)),
    canMove: open && left >= MOVE_LEAD_MIN,
    canCancel: open && !asked,
    byPlan: a.planId !== null,
    version: a.version,
  };
}

/** Ровные :00 и :30; остальное время — только если ровного у врача в этот день нет. Пояс клиники смещён на целые часы. */
export function offeredSlots(day: Pick<FreeDayDto, 'slots'>, now: number): FreeDayDto['slots'] {
  const earliest = now + BOOK_LEAD_MIN * 60_000;
  const open = day.slots.filter((x) => Date.parse(x.start) >= earliest);
  const round = (x: { start: string }) => (Date.parse(x.start) / 60_000) % 30 === 0;
  const hasRound = new Set(open.filter(round).map((x) => x.doctorId));
  return open.filter((x) => round(x) || !hasRound.has(x.doctorId));
}
