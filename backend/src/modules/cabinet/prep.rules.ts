/**
 * Что пациент заполняет сам до визита. Те же правила, что в вёрстке (web/src/domain/arrival.ts):
 * совпадение проверяет test/prep-match-web.test.ts.
 */
export const CONTRACT_FIELDS = ['passport', 'passportIssued', 'address', 'email', 'inn', 'sex', 'repName', 'repDoc'] as const;
export type ContractField = (typeof CONTRACT_FIELDS)[number];
export type ContractForm = Record<ContractField, string>;

export const HEALTH_FORM_VALID_MONTHS = 12;

export function contractErrors(form: ContractForm, minor: boolean): Partial<Record<ContractField, string>> {
  const errs: Partial<Record<ContractField, string>> = {};
  for (const k of ['passport', 'passportIssued', 'address'] as const) if (!form[k].trim()) errs[k] = 'Нужен для договора';
  if (!form.sex) errs.sex = 'Укажите пол: он нужен для медкарты 043/у';
  if (form.inn && !/^\d{12}$/.test(form.inn)) errs.inn = 'ИНН физлица — 12 цифр';
  if (form.email && !/^\S+@\S+\.\S+$/.test(form.email)) errs.email = 'Проверьте адрес';
  if (minor) for (const k of ['repName', 'repDoc'] as const) if (!form[k].trim()) errs[k] = 'Для пациента младше 18 лет';
  return errs;
}

/** Первичный пациент или не хватает подписей — тогда спрашиваем недостающее, иначе не беспокоим. */
export const missingFields = (form: ContractForm, minor: boolean, a: { firstVisit: boolean; adminDocsReady: boolean }): ContractField[] =>
  a.firstVisit || !a.adminDocsReady ? CONTRACT_FIELDS.filter((k) => contractErrors(form, minor)[k]) : [];
