import { inQuietHours, type QuietHours, scheduleReminder } from '../../domain/notifications/quiet-hours';

export const RULE_CODES = ['visit_24h', 'visit_2h', 'recall'] as const;
export type RuleCode = (typeof RULE_CODES)[number];
export interface RuleValues {
  value: number;
  enabled: boolean;
  template: string;
}
export interface Settings {
  rules: Record<RuleCode, RuleValues>;
  /** ЧЧ:ММ по времени клиники. */
  quietFrom: string;
  quietTo: string;
}

/** Подписи правил на экране и пределы срока. Совпадают с демо (test/reminders-match-web.test.ts). */
export const RULES: Record<RuleCode, { name: string; hint: string; unit: string; max: number }> = {
  visit_24h: { name: 'Напоминание о визите', hint: 'Ответ меняет статус на «Подтвердил» или создаёт запрос на отмену', unit: 'за, часов', max: 168 },
  visit_2h: { name: 'Напоминание в день визита', hint: 'Без запроса подтверждения', unit: 'за, часов', max: 12 },
  recall: { name: 'Повторный визит', hint: 'Если врач назначил срок, а пациент не записался', unit: 'через, дней после срока', max: 90 },
};

export const DEFAULTS: Settings = {
  rules: {
    visit_24h: { value: 24, enabled: true, template: '{имя}, напоминаем о визите {дата} в {время}, врач {врач}. Адрес: {адрес}. Ответьте: 1 — приду, 2 — отменить.' },
    visit_2h: { value: 2, enabled: true, template: '{имя}, ждём вас сегодня в {время}. Адрес: {адрес}.' },
    recall: { value: 1, enabled: true, template: '{имя}, врач {врач} рекомендовал повторный визит. Запишитесь по телефону клиники.' },
  },
  quietFrom: '22:00',
  quietTo: '09:00',
};

/** НПМ-05: диагноза и услуг здесь нет намеренно — врачебная тайна. */
export const TEMPLATE_VARS = ['{имя}', '{дата}', '{время}', '{врач}', '{адрес}'] as const;
type TemplateVar = (typeof TEMPLATE_VARS)[number];
/** У повторного визита ещё нет ни даты, ни времени. */
const NOT_IN: Partial<Record<RuleCode, TemplateVar[]>> = { recall: ['{дата}', '{время}'] };

/** Инициалы врача кончаются точкой: вторая, из шаблона, лишняя. */
export const renderTemplate = (template: string, values: Record<TemplateVar, string>) =>
  TEMPLATE_VARS.reduce((s, v) => s.split(v).join(values[v]), template).replace(/(?<!\.)\.\.(?!\.)/g, '.');
export function wrongVars(code: RuleCode, template: string): string[] {
  const allowed = TEMPLATE_VARS.filter((v) => !NOT_IN[code]?.includes(v)) as string[];
  return (template.match(/\{[^}]+\}/g) ?? []).filter((v) => !allowed.includes(v));
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
export const quietOf = (s: Settings): QuietHours => ({ startMin: minutes(s.quietFrom), endMin: minutes(s.quietTo) });

/** Смещение часового пояса на момент, в минутах. */
export function tzOffset(timezone: string, at: Date): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(at).map((x) => [x.type, Number(x.value)]),
  ) as Record<string, number>;
  // Обе части в целых минутах: секунды в разборе даты не участвуют.
  return Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute) / 60_000 - Math.floor(at.getTime() / 60_000);
}
export const isQuiet = (s: Settings, timezone: string, at: Date) => inQuietHours(at, tzOffset(timezone, at), quietOf(s));

const HOUR = 60;
/** Повторный визит: сообщение уходит днём и имеет смысл неделю. */
export const RECALL_AT = '10:00';
export const RECALL_LIFE_DAYS = 7;

export interface Window {
  from: Date;
  until: Date;
}
/** Когда отправить напоминание о визите. null — не отправлять. */
export function visitWindow(code: 'visit_24h' | 'visit_2h', start: Date, s: Settings, timezone: string): Window | null {
  const rule = s.rules[code];
  if (!rule.enabled) return null;
  const from = scheduleReminder(start, rule.value * HOUR, tzOffset(timezone, start), quietOf(s));
  if (!from) return null;
  if (code === 'visit_2h') {
    // В тексте «сегодня»: накануне вечером такое сообщение неверно.
    const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(d);
    return day(from) === day(start) ? { from, until: start } : null;
  }
  // Опоздавшее первое напоминание уступает второму, иначе пациент получит два сразу.
  const second = visitWindow('visit_2h', start, s, timezone);
  return { from, until: second && second.from > from ? second.from : start };
}

/** НПМ-03: ответ пациента. null — не понято. */
export function parseReply(text: string): 'yes' | 'no' | 'stop' | null {
  const t = text.trim().toLowerCase().replace(/[.!,"«»]+/g, '').trim();
  if (['1', 'да', 'приду', '1 приду', '1 — приду'].includes(t)) return 'yes';
  if (['2', 'нет', 'отменить', 'отмена', '2 отменить', '2 — отменить'].includes(t)) return 'no';
  if (['стоп', 'stop', 'отписаться'].includes(t)) return 'stop';
  return null;
}
