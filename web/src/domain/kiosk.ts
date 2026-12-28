import type { ContractField, ContractForm } from './arrival';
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

export type KioskData = Partial<ContractForm>;

/** Методы публичного фасада. Кто стоит у киоска, сервер помнит в сеансе. */
export interface KioskApi {
  /** POST /kiosk/identify. Пустой список: нет пациента или нет визита на сегодня, для киоска это одно и то же. */
  identify(phone: string, birthDate: string): Promise<KioskVisit[]>;
  /** POST /kiosk/check-in. Ставит «Пришёл». */
  checkIn(visitId: string): Promise<KioskNeeds>;
  /** POST /kiosk/data. В карточку попадёт после сверки администратором. */
  submitData(data: KioskData, consent: boolean): Promise<void>;
  /** POST /kiosk/health-form. Ответы до приёма подтверждает врач. */
  submitHealth(answers: HealthAnswers, consent: boolean): Promise<void>;
  /** GET /kiosk/result: нужен ли администратор. */
  result(): Promise<{ start: Iso; desk: boolean }>;
  /** POST /kiosk/finish. Закрывает сеанс. */
  finish(): Promise<void>;
}
