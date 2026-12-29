import { holdsSlot, MOVABLE_STATUSES } from './appointment';
import type { FreeDay } from './schedule';
import { addMinutes, clinicParts } from './time';
import type { Appointment, Iso, Kop } from './types';

/**
 * Личный кабинет пациента на сайте клиники (ЛК).
 * Типы описывают публичный фасад /api/public/v1: здесь только то, что можно показать самому пациенту.
 * Кабинета, медицинских сведений, долга и служебных статусов в ответах нет.
 */

/** Раньше этого срока до визита клиника не успеет подготовиться. */
export const BOOK_LEAD_MIN = 120;
/** Позже этого срока перенести сам пациент уже не может: освободившееся время никто не займёт. */
export const MOVE_LEAD_MIN = 240;
/** Подтверждать визит раньше незачем: за две недели планы ещё поменяются. С этого же срока уходит напоминание. */
export const CONFIRM_WINDOW_MIN = 24 * 60;
export const HORIZON_DAYS = 30;
/** Больше предстоящих записей на одного пациента с сайта не принимаем: защита от захвата расписания. */
export const MAX_UPCOMING = 2;
export const COMPLAINT_MAX = 300;

export interface CabinetOffer {
  id: string;
  title: string;
  hint: string;
  durationMin: number;
  priceKop: Kop;
  /** Острая боль: просим описать, что беспокоит, и предлагаем самое раннее время. */
  urgent?: boolean;
}

export interface CabinetDoctor {
  id: string;
  fullName: string;
  specialty: string;
  practiceSince?: number;
  bio?: string;
}

export interface CabinetInfo {
  now: Iso;
  clinicPhone: string;
  clinicAddress: string;
  doctors: CabinetDoctor[];
  offers: CabinetOffer[];
  /** Сервер в режиме проверки: код входа виден на экране, SMS не уходит. */
  testMode?: boolean;
  /** Приложение старше этой версии с сервером уже не работает и просит обновиться. */
  minAppVersion?: string;
}

export interface CabinetPerson {
  id: string;
  /** Имя и первая буква фамилии. */
  name: string;
  child: boolean;
}

/** guest: номер не подтверждён. phone: код верный, но пациент ещё не назван. */
export type CabinetSession = { stage: 'guest' } | { stage: 'phone'; phone: string } | { stage: 'ready'; phone: string; people: CabinetPerson[] };

export type CabinetVisitState = 'booked' | 'confirmed' | 'cancel_requested' | 'in_clinic' | 'completed' | 'missed' | 'cancelled';

export interface CabinetVisit {
  id: string;
  start: Iso;
  end: Iso;
  title: string;
  doctorId: string;
  state: CabinetVisitState;
  canConfirm: boolean;
  canMove: boolean;
  canCancel: boolean;
  /** Визит по плану лечения: срок назначил врач, перенести можно только на более поздний день. */
  byPlan: boolean;
  version: number;
}

export interface CabinetSlot {
  start: Iso;
  doctorId: string;
}
export interface CabinetDay {
  date: string;
  slots: CabinetSlot[];
}

export interface NewPersonInput {
  lastName: string;
  firstName: string;
  middleName: string;
  birthDate: string;
  /** Обязателен, если пациенту меньше 18 лет. */
  representative?: string;
  reminders: boolean;
}

/** Методы публичного фасада. Личность пациента сервер берёт из сессии, а не из запроса. */
export interface CabinetApi {
  /** GET /info */
  info(): Promise<CabinetInfo>;
  /** GET /me */
  session(): Promise<CabinetSession>;
  /** POST /auth/otp. Ответ одинаковый для знакомого и незнакомого номера. */
  sendCode(phone: string, consent: boolean): Promise<{ resendInSec: number; demoCode?: string }>;
  /** POST /auth/otp/verify */
  verifyCode(phone: string, code: string): Promise<void>;
  /** POST /me/identify. false: карточки с таким телефоном и датой рождения нет. */
  identify(birthDate: string): Promise<{ found: boolean }>;
  /** POST /me/people */
  addPerson(input: NewPersonInput): Promise<CabinetPerson>;
  /** POST /auth/logout */
  signOut(): Promise<void>;
  /** GET /me/people/{id}/appointments */
  visits(personId: string): Promise<CabinetVisit[]>;
  /** GET /slots */
  slots(q: { personId: string; offerId: string } | { visitId: string }): Promise<CabinetDay[]>;
  /** POST /me/people/{id}/appointments */
  book(input: { personId: string; offerId: string; slot: CabinetSlot; complaint?: string }): Promise<CabinetVisit>;
  /** PATCH /me/appointments/{id} */
  move(visitId: string, slot: CabinetSlot, version: number): Promise<void>;
  /** POST /me/appointments/{id}/confirm. Он же отзывает просьбу об отмене. */
  confirm(visitId: string, version: number): Promise<void>;
  /** POST /me/appointments/{id}/cancel-request */
  requestCancel(visitId: string, version: number): Promise<void>;
}

const minutesLeft = (start: Iso, now: Iso) => (Date.parse(start) - Date.parse(now)) / 60_000;

/** Визит в ближайшие сутки. Пациент сам выбрал такое время только что, поэтому звонить и переспрашивать его не нужно. */
export const soon = (start: Iso, now: Iso) => minutesLeft(start, now) <= CONFIRM_WINDOW_MIN;

export const isUpcoming = (a: Pick<Appointment, 'status' | 'start' | 'end'>, now: Iso) => holdsSlot(a as Appointment) && a.status !== 'completed' && Date.parse(a.end) > Date.parse(now);

const STATE: Record<Appointment['status'], CabinetVisitState> = {
  booked: 'booked',
  confirmed: 'confirmed',
  arrived: 'in_clinic',
  in_chair: 'in_clinic',
  completed: 'completed',
  no_show: 'missed',
  cancelled: 'cancelled',
};

export function toCabinetVisit(a: Appointment, now: Iso): CabinetVisit {
  const open = MOVABLE_STATUSES.includes(a.status) && minutesLeft(a.start, now) > 0;
  const asked = open && Boolean(a.cancelRequestedAt);
  return {
    id: a.id,
    start: a.start,
    end: a.end,
    // Название прошедшего приёма врач пишет для себя («Эндо 46, 2-й этап»): пациенту оно ни к чему.
    title: isUpcoming(a, now) ? a.title : 'Приём',
    doctorId: a.doctorId,
    state: asked ? 'cancel_requested' : STATE[a.status],
    canConfirm: open && (asked || (a.status === 'booked' && soon(a.start, now))),
    canMove: open && minutesLeft(a.start, now) >= MOVE_LEAD_MIN,
    canCancel: open && !asked,
    byPlan: Boolean(a.planId),
    version: a.version,
  };
}

/**
 * Что из свободного времени предложить пациенту. Начала каждые 15 минут дают десятки кнопок,
 * поэтому показываем ровные :00 и :30, а остальные — только если ровных у врача в этот день нет.
 */
export function offeredSlots(day: FreeDay, now: Iso, leadMin = BOOK_LEAD_MIN): CabinetDay {
  const earliest = Date.parse(addMinutes(now, leadMin));
  const open = day.slots.filter((x) => Date.parse(x.start) >= earliest);
  const round = (x: { start: Iso }) => clinicParts(x.start).mm % 30 === 0;
  const hasRound = new Set(open.filter(round).map((x) => x.doctorId));
  return { date: day.date, slots: open.filter((x) => round(x) || !hasRound.has(x.doctorId)).map(({ start, doctorId }) => ({ start, doctorId })) };
}
