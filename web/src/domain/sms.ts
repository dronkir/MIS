/**
 * Подсчёт SMS-сегментов. Кириллица кодируется в UCS-2: 70 символов в одной SMS,
 * 67 в каждой части длинной. Латиница и цифры (GSM-7): 160 / 153.
 */
const GSM7 =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM7_EXT = '^{}\\[~]|€';

export function smsSegments(text: string): { encoding: 'GSM-7' | 'UCS-2'; length: number; segments: number } {
  const isGsm = [...text].every((ch) => GSM7.includes(ch) || GSM7_EXT.includes(ch));
  if (isGsm) {
    const length = [...text].reduce((n, ch) => n + (GSM7_EXT.includes(ch) ? 2 : 1), 0);
    return { encoding: 'GSM-7', length, segments: length <= 160 ? 1 : Math.ceil(length / 153) };
  }
  const length = [...text].length;
  return { encoding: 'UCS-2', length, segments: length <= 70 ? 1 : Math.ceil(length / 67) };
}

export const TEMPLATE_VARS = ['{имя}', '{дата}', '{время}', '{врач}', '{адрес}'] as const;

export function renderTemplate(template: string, values: Record<(typeof TEMPLATE_VARS)[number], string>): string {
  return TEMPLATE_VARS.reduce((s, v) => s.split(v).join(values[v]), template);
}

/** Подстановки, которых нет в списке, — ошибка шаблона (например, попытка вставить диагноз). */
export function unknownVars(template: string): string[] {
  const found = template.match(/\{[^}]+\}/g) ?? [];
  return found.filter((v) => !(TEMPLATE_VARS as readonly string[]).includes(v));
}
