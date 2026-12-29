import { Transform } from 'class-transformer';
import type { Db, Trx } from '../db/database';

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

/** Копейки для текста сотруднику: «7 900,5 ₽». */
export const rub = (kop: number) => `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(kop / 100)} ₽`;
/** «2027-02-08» → «08.02.2027». */
export const dayText = (day: string) => day.split('-').reverse().join('.');

/** Телефон в E.164. Понимает «8 900…», «+7 (900)…», «900…»; null — не российский номер. */
export function normalizePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, '');
  if (d.length === 11 && (d[0] === '7' || d[0] === '8')) d = d.slice(1);
  return /^[3489]\d{9}$/.test(d) ? `+7${d}` : null;
}

/** Кто записал, перенёс, отменил: app_user.id → «Фамилия И. О.». */
export async function staffNames(db: Db, userIds: (string | null)[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds.filter((id) => id !== null))];
  if (ids.length === 0) return new Map();
  const rows = await db.selectFrom('app_user as u').innerJoin('employee as e', 'e.id', 'u.employee_id').select(['u.id', 'e.last_name', 'e.first_name', 'e.middle_name']).where('u.id', 'in', ids).execute();
  return new Map(rows.map((r) => [r.id, shortNameOf(r)]));
}

/** «08.02.2027 09:00» по времени клиники. */
export const localDateTime = (d: Date, timezone: string) =>
  new Intl.DateTimeFormat('ru-RU', { timeZone: timezone, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d).replace(',', '');

/** День клиники, а не сервера: сегодняшний или на указанный момент. */
export async function clinicToday(trx: Trx, clinicId: string, at = new Date()): Promise<string> {
  const { timezone } = await trx.selectFrom('clinic').select('timezone').where('id', '=', clinicId).executeTakeFirstOrThrow();
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(at);
}
