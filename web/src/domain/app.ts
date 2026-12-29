import type { ContractField, ContractForm } from './arrival';
import type { CabinetApi } from './cabinet';
import type { HealthAnswers } from './healthForm';
import type { Iso } from './types';

/**
 * Приложение пациента (ПРЛ). Вход, запись, перенос и отмена — правила кабинета на сайте (domain/cabinet.ts),
 * данные для договора и анкета здоровья — правила киоска (domain/arrival.ts, domain/healthForm.ts).
 * Своё у приложения только то, чего нет у сайта: долгий сеанс, закрытый ПИН-кодом, и подготовка к визиту из дома.
 */

export const PIN_LENGTH = 4;
/** После стольких ошибок подряд сеанс закрывается, войти можно только по SMS. */
export const PIN_ATTEMPTS = 5;
/** Свёрнутое приложение закрывается ПИН-кодом: телефон могли передать другому. */
export const LOCK_AFTER_MIN = 5;

/** Что осталось сделать до ближайшего визита. */
export interface VisitPrep {
  visitId: string;
  start: Iso;
  /** Поля договора, которых не хватает. Пусто — спрашивать нечего. */
  data: ContractField[];
  /** Пациент прислал данные, администратор ещё не сверил их с паспортом. */
  sent: boolean;
  /** Договор и согласия подписаны. Подпись пока только на бумаге в клинике. */
  signed: boolean;
  minor: boolean;
  sex: 'М' | 'Ж' | '';
  /** Письменного согласия на обработку ПДн нет: берём его до ввода данных. */
  consent: boolean;
  /** Анкеты здоровья нет или ей больше года. */
  health: boolean;
}

/** «Мои данные»: что записано в карточке. Правит карточку клиника, пациент присылает новое на сверку. */
export interface PersonProfile {
  fullName: string;
  birthDate: string;
  phone: string;
  minor: boolean;
  /** Номера документов сервер отдаёт закрытыми: целиком они пациенту не нужны, а телефон могут украсть. */
  fields: ContractForm;
  /** Поля, которые пациент прислал, а администратор ещё не сверил. В fields уже новое значение. */
  pending: ContractField[];
  consent: boolean;
  health: { status: 'missing' | 'expired' | 'ok'; filledAt?: Iso };
}

/** Номера документов: закрываем всё, кроме двух первых и двух последних знаков. */
export const SECRET_FIELDS: ContractField[] = ['passport', 'repDoc', 'inn'];
export const hideNumber = (v: string) => [...v].map((c, i) => (i < 2 || i >= v.length - 2 || c === ' ' ? c : '•')).join('');

/** Новый паспорт — новое и «кем выдан», другой представитель — и другой его паспорт: старая запись к ним не подходит. */
export const changeErrors = (data: Partial<ContractForm>): Partial<Record<ContractField, string>> =>
  ({
    ...(data.passport?.trim() && !data.passportIssued?.trim() && { passportIssued: 'Укажите для нового документа' }),
    ...(data.repName?.trim() && !data.repDoc?.trim() && { repDoc: 'Укажите паспорт этого представителя' }),
  });

/** Методы публичного фасада, которых нет у кабинета на сайте. */
export interface AppApi extends CabinetApi {
  /** GET /me/people/{id}/prep. null: предстоящих визитов нет, данных без повода не собираем. */
  prep(personId: string): Promise<VisitPrep | null>;
  /** POST /me/people/{id}/submissions. В карточку попадёт после сверки администратором. */
  submitData(personId: string, data: Partial<ContractForm>, consent: boolean): Promise<void>;
  /** GET /me/people/{id}/profile */
  profile(personId: string): Promise<PersonProfile>;
  /** POST /me/people/{id}/profile-changes. Визит не нужен: пациент сам решил обновить карточку. */
  changeData(personId: string, data: Partial<ContractForm>, consent: boolean): Promise<void>;
  /** POST /me/people/{id}/health-form. Ответы на приёме подтверждает врач. */
  submitHealth(personId: string, answers: HealthAnswers, consent: boolean): Promise<void>;
  /** GET /me/people/{id}/reminders */
  reminders(personId: string): Promise<boolean>;
  /** PUT /me/people/{id}/reminders. Выключить — значит отозвать согласие на напоминания. */
  setReminders(personId: string, on: boolean): Promise<void>;
  /** DELETE /me. Закрывает вход со всех устройств. Медкарту и записи клиника хранит. */
  deleteAccess(): Promise<void>;
}

/** Что экранам нужно от телефона. На стенде это заглушка, в приложении — оболочка из mobile/. */
export interface AppDevice {
  hasPin(): Promise<boolean>;
  /** null: стереть. */
  setPin(pin: string | null): Promise<void>;
  /** Ошибки считает и помнит телефон: перезапуск приложения попыток не добавляет. left 0 — не подходит уже никакой код. */
  checkPin(pin: string): Promise<{ ok: boolean; left: number }>;
  pinAttemptsLeft(): Promise<number>;
  /** none: датчика нет или в телефоне не заведены лицо и палец. */
  biometrics(): Promise<'none' | 'off' | 'on'>;
  setBiometrics(on: boolean): Promise<void>;
  askBiometrics(): Promise<boolean>;
  /** Кнопка «Назад» на Android. Обработчик отвечает false, когда идти назад некуда. Возвращает отписку. */
  onBack(handler: () => boolean): () => void;
  /** Пациент нажал на уведомление о визите. Возвращает отписку. */
  onReminderOpen(handler: () => void): () => void;
}
