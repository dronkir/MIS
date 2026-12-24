import { Transform } from 'class-transformer';
import type { Trx } from '../db/database';

export const cleanText = (v: unknown) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : v);
/** Убирает лишние пробелы до проверки поля; пустая строка необязательного поля считается отсутствием значения. */
export const Trim = (opts: { emptyAsUndefined?: boolean } = {}) =>
  Transform(({ value }) => {
    const v = cleanText(value);
    return opts.emptyAsUndefined && v === '' ? undefined : v;
  });

type Named = { last_name: string; first_name: string; middle_name: string | null };
export const fullNameOf = (e: Named) => [e.last_name, e.first_name, e.middle_name].filter(Boolean).join(' ');
export const shortNameOf = (e: Named) => [e.last_name, ...[e.first_name, e.middle_name].filter(Boolean).map((x) => `${x![0]}.`)].join(' ');

/** Телефон в E.164. Понимает «8 900…», «+7 (900)…», «900…»; null — не российский номер. */
export function normalizePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, '');
  if (d.length === 11 && (d[0] === '7' || d[0] === '8')) d = d.slice(1);
  return /^[3489]\d{9}$/.test(d) ? `+7${d}` : null;
}

/** День клиники, а не сервера: сегодняшний или на указанный момент. */
export async function clinicToday(trx: Trx, clinicId: string, at = new Date()): Promise<string> {
  const { timezone } = await trx.selectFrom('clinic').select('timezone').where('id', '=', clinicId).executeTakeFirstOrThrow();
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(at);
}
