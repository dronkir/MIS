import { adminDocsReady } from './consents';
import { ageOn } from './time';
import type { Patient, SubmissionData } from './types';

/**
 * Правила прихода (ПАЦ-08). Одни и те же для администратора на экране «Оформление прихода» и для пациента
 * в киоске: киоск не имеет своей логики, он только спрашивает другими словами.
 */
export type ContractForm = Record<'passport' | 'passportIssued' | 'address' | 'email' | 'inn' | 'sex' | 'repName' | 'repDoc', string>;
export type ContractField = keyof ContractForm;

export const isMinor = (birthDate: string, today: string) => ageOn(birthDate, today) < 18;

/** Первичный пациент или не хватает документов: «Пришёл» одной кнопкой не ставится, сначала оформление (К-2). */
export const needsArrivalForm = (a: { firstVisit: boolean; adminDocsReady: boolean }) => a.firstVisit || !a.adminDocsReady;

export function contractErrors(form: ContractForm, minor: boolean): Partial<Record<ContractField, string>> {
  const errs: Partial<Record<ContractField, string>> = {};
  if (!form.passport.trim()) errs.passport = 'Нужен для договора';
  if (!form.passportIssued.trim()) errs.passportIssued = 'Нужен для договора';
  if (!form.address.trim()) errs.address = 'Нужен для договора';
  if (!form.sex) errs.sex = 'Укажите пол: он нужен для медкарты 043/у';
  if (form.inn && !/^\d{12}$/.test(form.inn)) errs.inn = 'ИНН физлица — 12 цифр';
  if (form.email && !/^\S+@\S+\.\S+$/.test(form.email)) errs.email = 'Проверьте адрес';
  if (minor && !form.repName.trim()) errs.repName = 'Для пациента младше 18 лет';
  if (minor && !form.repDoc.trim()) errs.repDoc = 'Для пациента младше 18 лет';
  return errs;
}

/** Данные договора из карточки. То, что пациент уже прислал сам, учитывается: второй раз не спрашиваем. */
export function contractForm(p: Patient, submitted: SubmissionData = {}): ContractForm {
  const rep = submitted.representative ?? p.representative;
  return {
    passport: submitted.passport ?? p.passport ?? '',
    passportIssued: submitted.passportIssued ?? p.passportIssued ?? '',
    address: submitted.address ?? p.address ?? '',
    email: submitted.email ?? p.email ?? '',
    inn: submitted.inn ?? p.inn ?? '',
    sex: submitted.sex ?? p.sex,
    repName: rep?.fullName ?? '',
    repDoc: rep?.document ?? '',
  };
}

/** Без сотрудника клиники не обойтись, пока нет подписей или не сверены данные, которые пациент ввёл сам. */
export const needsPapers = (p: Patient, submitted?: unknown) => !adminDocsReady(p) || Boolean(submitted);

/** Что спрашиваем у самого пациента, по порядку. ИНН нужен для вычета, киоск его не спрашивает. */
export type AskedField = Exclude<ContractField, 'inn'>;
export const ASK_ORDER: AskedField[] = ['sex', 'passport', 'passportIssued', 'address', 'repName', 'repDoc', 'email'];
const EMPTY: ContractForm = { passport: '', passportIssued: '', address: '', email: '', inn: '', sex: '', repName: '', repDoc: '' };

export const maskPassport = (raw: string) => {
  const d = raw.replace(/\D/g, '').slice(0, 10);
  return [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join(' ');
};

export const ASK: Record<Exclude<ContractField, 'sex'>, { title: string; childTitle?: string; hint?: string; placeholder?: string }> = {
  passport: { title: 'Серия и номер паспорта', childTitle: 'Свидетельство о рождении или паспорт ребёнка: серия и номер', placeholder: '00 00 000000' },
  passportIssued: { title: 'Кем и когда выдан паспорт', childTitle: 'Кем и когда выдан документ ребёнка', hint: 'Как в документе. Можно сокращать' },
  address: { title: 'Адрес регистрации', hint: 'Город, улица, дом, квартира' },
  repName: { title: 'Фамилия, имя и отчество родителя', hint: 'Или другого законного представителя' },
  repDoc: { title: 'Паспорт родителя: серия и номер', placeholder: '00 00 000000' },
  inn: { title: 'ИНН', hint: 'Необязательно. Нужен для справки на налоговый вычет', placeholder: '12 цифр' },
  email: { title: 'Электронная почта для чека', hint: 'Необязательно. Можно пропустить', placeholder: 'name@mail.ru' },
};

/** Паспорт РФ — 10 цифр. В свидетельстве о рождении серия с буквами. */
export const isPassportField = (field: ContractField, minor: boolean) => field === 'repDoc' || (field === 'passport' && !minor);

/** Ошибка одного ответа пациента. Почта и ИНН необязательны. */
export function askedFieldError(field: ContractField, value: string, minor: boolean): string | undefined {
  if (!value.trim()) return field === 'email' || field === 'inn' ? undefined : 'Заполните поле';
  if (isPassportField(field, minor) && value.replace(/\D/g, '').length !== 10) return 'В серии и номере 10 цифр';
  return contractErrors({ ...EMPTY, [field]: value }, minor)[field];
}
