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

/** Администратор нужен, пока нет подписей или не сверены данные, которые пациент ввёл сам. */
export const needsDesk = (p: Patient, submitted?: unknown) => !adminDocsReady(p) || Boolean(submitted);
