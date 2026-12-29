import type { ReminderRule, ReminderSettings } from './types';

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
  // Инициалы врача кончаются точкой: вторая, из шаблона, лишняя.
  return TEMPLATE_VARS.reduce((s, v) => s.split(v).join(values[v]), template).replace(/(?<!\.)\.\.(?!\.)/g, '.');
}

/** Подстановки, которых нет в списке, — ошибка шаблона (например, попытка вставить диагноз). */
export function unknownVars(template: string, allowed: readonly string[] = TEMPLATE_VARS): string[] {
  return (template.match(/\{[^}]+\}/g) ?? []).filter((v) => !allowed.includes(v));
}

/** У повторного визита ещё нет ни даты, ни времени. */
export const varsFor = (code: ReminderRule['code']) => TEMPLATE_VARS.filter((v) => code !== 'recall' || (v !== '{дата}' && v !== '{время}'));

/** Пределы срока, как на сервере (backend/test/reminders-match-web.test.ts). */
export const RULE_MAX: Record<ReminderRule['code'], number> = { visit_24h: 168, visit_2h: 12, recall: 90 };

/** Почему настройки нельзя сохранить. */
export function settingsError({ rules, quietFrom, quietTo }: Pick<ReminderSettings, 'rules' | 'quietFrom' | 'quietTo'>): string | undefined {
  if (!quietFrom || !quietTo || quietFrom === quietTo) return 'Укажите тихие часы: ночью напоминания отправлять нельзя.';
  for (const r of rules) {
    if (!Number.isInteger(r.value) || r.value < 1 || r.value > RULE_MAX[r.code]) return `«${r.name}»: укажите срок от 1 до ${RULE_MAX[r.code]}.`;
    if (!r.template.trim()) return `«${r.name}»: текст шаблона не может быть пустым.`;
    const bad = unknownVars(r.template, varsFor(r.code));
    if (bad.length) return `«${r.name}»: такие подстановки здесь не действуют: ${bad.join(', ')}.`;
  }
  const value = (code: ReminderRule['code']) => rules.find((r) => r.code === code)!.value;
  return value('visit_2h') >= value('visit_24h') ? 'Напоминание в день визита должно уходить позже первого.' : undefined;
}
