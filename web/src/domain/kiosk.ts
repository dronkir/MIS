import type { ContractField, ContractForm } from './arrival';
import type { CabinetDay, CabinetInfo, CabinetSlot, NewPersonInput } from './cabinet';
import type { HealthAnswers } from './healthForm';
import type { Iso, Kop } from './types';

/**
 * Киоск самообслуживания (КИО). Стоит в общем холле, поэтому в ответах нет ни имени, ни врача, ни услуги, ни того,
 * что уже записано в карточке: только время визита, названия полей, которых не хватает, и суммы к оплате.
 */

/** Без действий киоск возвращается к началу: следующий пациент не должен увидеть чужие ответы. */
export const IDLE_SEC = 60;
/** За сколько секунд до сброса спросить «Вы ещё здесь?». */
export const IDLE_WARN_SEC = 15;
/** Итоговый экран читают быстро, а очередь ждёт. */
export const DONE_SEC = 20;
/** Время визита успевают сфотографировать: талон киоск не печатает. */
export const BOOKED_SEC = 40;
/** Пациент уже в клинике, дорога ему не нужна: только отметиться и оформить документы. */
export const KIOSK_LEAD_MIN = 15;
export const MAX_ATTEMPTS = 5;
export const LOCK_MIN = 5;

export interface KioskVisit {
  id: string;
  start: Iso;
}

export interface KioskNeeds {
  start: Iso;
  /** Отметка уже стояла: пациент подошёл второй раз. */
  already: boolean;
  /** Поля договора, которых нет ни в карточке, ни в присланных данных. Пусто — шаг пропускается. */
  data: ContractField[];
  minor: boolean;
  /** От пола зависит состав анкеты здоровья. */
  sex: 'М' | 'Ж' | '';
  /** Согласия на обработку ПДн ещё нет: берём его до ввода данных. */
  consent: boolean;
  /** Анкеты здоровья нет или ей больше года. */
  health: boolean;
}

/** Кто записывается к врачу. Имени из карточки здесь нет. */
export interface KioskBooker {
  /** Карточка нашлась. Иначе спрашиваем ФИО. */
  known: boolean;
  minor: boolean;
  consent: boolean;
}
export type KioskNewPerson = Omit<NewPersonInput, 'birthDate'>;
/** Услуги и врачи те же, что в кабинете на сайте, но вместо «Болит зуб» осмотр у того, кто раньше свободен. */
export type KioskBookingInfo = Pick<CabinetInfo, 'offers' | 'doctors'>;

/** Счёт пациента: только суммы. За какие услуги, сказал врач и написано в чеке. */
export interface KioskBill {
  /** Приёмы, закрытые сегодня, до скидки. */
  visitKop: Kop;
  /** Разовая скидка, которую согласовала управляющая. */
  discountKop: Kop;
  discountPending: boolean;
  /** Сколько с аванса на счёте пойдёт в сегодняшний приём. */
  advanceKop: Kop;
  debtKop: Kop;
  /** Касса киоска на связи. Без неё деньги брать нельзя: чека не будет. */
  online: boolean;
}
export type KioskBillAnswer = { state: 'none' | 'checking' } | { state: 'bill'; bill: KioskBill };
export type KioskReceipt = { by: 'print' } | { by: 'sms' } | { by: 'email'; email: string };
export interface KioskPayInput {
  /** card: терминал, карту или СБП пациент выбирает на нём. advance: аванса хватило на весь приём, банк не нужен. */
  method: 'card' | 'advance';
  withDebt: boolean;
  /** Сумма на экране. Если счёт успел измениться, деньги не списываем. */
  expectedKop: Kop;
  receipt: KioskReceipt;
}
/** unknown: связь с банком пропала, деньги могли списаться. Второй раз платить нельзя, пока сотрудник не проверит. */
export type KioskPayOutcome = { result: 'paid'; receipt?: 'done' | 'later' } | { result: 'declined' | 'cancelled' | 'unknown' };
/** Демо: чем кончится оплата в киоске. */
export type KioskBank = 'ok' | 'declined' | 'lost' | 'no_receipt' | 'no_register';

export const kioskTotal = (b: KioskBill, withDebt: boolean): Kop => b.visitKop - b.discountKop - b.advanceKop + (withDebt ? b.debtKop : 0);

export type KioskData = Partial<ContractForm>;

/** Методы публичного фасада. Кто стоит у киоска, сервер помнит в сеансе. */
export interface KioskApi {
  /** POST /kiosk/identify. Пустой список: нет пациента или нет визита на сегодня, для киоска это одно и то же. */
  identify(phone: string, birthDate: string): Promise<KioskVisit[]>;
  /** POST /kiosk/check-in. Ставит «Пришёл». */
  checkIn(visitId: string): Promise<KioskNeeds>;
  /** POST /kiosk/data. В карточку попадёт после сверки с паспортом сотрудником клиники. */
  submitData(data: KioskData, consent: boolean): Promise<void>;
  /** POST /kiosk/health-form. Ответы до приёма подтверждает врач. */
  submitHealth(answers: HealthAnswers, consent: boolean): Promise<void>;
  /** GET /kiosk/result: остались ли сверка паспорта и подписи. */
  result(): Promise<{ start: Iso; papers: boolean }>;
  /** POST /kiosk/booking/identify. Пациент без карточки не ошибка: он мог прийти впервые. */
  bookIdentify(phone: string, birthDate: string): Promise<KioskBooker>;
  /** POST /kiosk/booking/person. Карточка для пациента, которого не нашли. */
  bookPerson(input: KioskNewPerson, consent: boolean): Promise<void>;
  /** GET /kiosk/booking/info */
  bookInfo(): Promise<KioskBookingInfo>;
  /** GET /kiosk/booking/slots */
  bookSlots(offerId: string): Promise<CabinetDay[]>;
  /** POST /kiosk/booking. Правила те же, что в кабинете (ЛК-03). */
  book(input: { offerId: string; slot: CabinetSlot }, consent: boolean): Promise<{ start: Iso }>;
  /** POST /kiosk/payment/identify. «none»: пациента нет, платить нечего или врач ещё не закрыл приём, для киоска это одно и то же. */
  payIdentify(phone: string, birthDate: string): Promise<KioskBillAnswer>;
  /** POST /kiosk/payment. Отвечает, когда ответил банк. */
  pay(input: KioskPayInput): Promise<KioskPayOutcome>;
  /** POST /kiosk/payment/cancel. Если банк уже одобрил, оплата остаётся. */
  payCancel(): Promise<void>;
  /** POST /kiosk/payment/cash. Визит в очереди «К оплате» получает пометку «Платит наличными». */
  payCash(): Promise<void>;
  /** POST /kiosk/finish. Закрывает сеанс. */
  finish(): Promise<void>;
}
