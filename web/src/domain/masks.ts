/**
 * Маски ввода (замечание 10 от 08.12).
 * Телефон: только российские номера, вид «+7 900 000-12-34» — в нём же номер хранится
 * в демо-данных. Дата рождения: «ДД.ММ.ГГГГ», не в будущем, не старше 120 лет.
 */
import { ageOn, parseRuDate } from './time';

/** Десять цифр номера после кода страны. Понимает «8 900…», «+7(900)…», «900…». */
export function phoneDigits(raw: string): string {
  let d = raw.replace(/\D/g, '');
  if (d.length > 0 && (d[0] === '7' || d[0] === '8')) d = d.slice(1);
  return d.slice(0, 10);
}

/** Применяет маску на каждом вводе: «+7 900 000-12-34». Пустой ввод — пустая строка. */
export function maskPhone(raw: string): string {
  const d = phoneDigits(raw);
  if (!raw.trim() || (d.length === 0 && !/[78+]/.test(raw))) return '';
  let out = '+7';
  if (d.length > 0) out += ` ${d.slice(0, 3)}`;
  if (d.length > 3) out += ` ${d.slice(3, 6)}`;
  if (d.length > 6) out += `-${d.slice(6, 8)}`;
  if (d.length > 8) out += `-${d.slice(8, 10)}`;
  return out;
}

export function isCompletePhone(value: string): boolean {
  return phoneDigits(value).length === 10;
}

/** Ошибка для поля телефона или null. */
export function phoneError(value: string): string | null {
  if (!value.trim()) return 'Укажите телефон';
  if (!isCompletePhone(value)) return 'Телефон: 10 цифр после +7, например +7 900 000-12-34';
  if (!/^9/.test(phoneDigits(value)) && !/^[348]/.test(phoneDigits(value))) return 'Проверьте код: российский номер начинается с 3, 4, 8 или 9';
  return null;
}

/** Маска даты: цифры, точки подставляются сами. Стирание работает как обычно. */
export function maskDate(raw: string): string {
  const d = raw.replace(/\D/g, '').slice(0, 8);
  if (d.length <= 2) return d.length === 2 && raw.endsWith('.') ? `${d}.` : d;
  if (d.length <= 4) return `${d.slice(0, 2)}.${d.slice(2)}${d.length === 4 && raw.endsWith('.') ? '.' : ''}`;
  return `${d.slice(0, 2)}.${d.slice(2, 4)}.${d.slice(4)}`;
}

/** Проверка даты рождения: «ГГГГ-ММ-ДД» или текст ошибки. */
export function checkBirthDate(value: string, today: string): { iso: string } | { error: string } {
  if (!value.trim()) return { error: 'Укажите дату рождения' };
  const iso = parseRuDate(value);
  if (!iso) return { error: 'Дата в формате ДД.ММ.ГГГГ, например 14.05.1992' };
  if (iso > today) return { error: 'Дата рождения не может быть в будущем' };
  if (ageOn(iso, today) > 120) return { error: 'Проверьте год рождения' };
  return { iso };
}

/** Ссылка, по которой телефон или программа телефонии сразу набирает номер. */
export const telHref = (phone: string) => `tel:${phone.replace(/[^+\d]/g, '')}`;

/** Почта для сверки без раскрытия: «s•••@mail.ru». */
export function hideEmail(email: string): string {
  const [name = '', host = ''] = email.split('@');
  return `${name.slice(0, 1)}•••@${host}`;
}

export const emailError = (v: string) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) ? undefined : 'Проверьте адрес: нужен вид name@mail.ru.');
