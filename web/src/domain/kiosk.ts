import type { ContractField, ContractForm } from './arrival';
import type { CabinetDay, CabinetInfo, CabinetSlot, NewPersonInput } from './cabinet';
import type { HealthAnswers } from './healthForm';
import type { Iso } from './types';

/**
 * Киоск самообслуживания (КИО). Стоит в общем холле, поэтому в ответах нет ни имени, ни врача, ни услуги, ни того,
 * что уже записано в карточке: только время визита и названия полей, которых не хватает.
 */

/** Без действий киоск возвращается к началу: следующий пациент не должен увидеть чужие ответы. */
export const IDLE_SEC = 60;
/** За сколько секунд до сброса спросить «Вы ещё здесь?». */
export const IDLE_WARN_SEC = 15;
/** Итоговый экран читают быстро, а очередь ждёт. */
export const DONE_SEC = 20;
/** Время визита успевают сфотографировать: талон киоск не печатает. */
export const BOOKED_SEC = 40;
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
/** Кого и на что можно записать: те же услуги и врачи, что в кабинете на сайте. */
export type KioskBookingInfo = Pick<CabinetInfo, 'offers' | 'doctors'>;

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
  book(input: { offerId: string; slot: CabinetSlot; complaint?: string }, consent: boolean): Promise<{ start: Iso }>;
  /** POST /kiosk/finish. Закрывает сеанс. */
  finish(): Promise<void>;
}
