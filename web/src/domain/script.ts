import type { BookingScript } from './types';

export interface ScriptVars {
  doctor: string;
  specialty: string;
  date: string;
  time: string;
  address: string;
  price: string;
  firstVisit: boolean;
}

/** Подставляет данные записи в шаблон текста для оператора (замечание 7). */
export function renderScript(tpl: BookingScript, v: ScriptVars): string[] {
  const fill = (t: string) =>
    t.replace(/\{(\w+)\}/g, (m, k: string) => {
      const val = (v as unknown as Record<string, unknown>)[k];
      return typeof val === 'string' ? val : m;
    });
  const parts = [fill(tpl.text)];
  if (v.firstVisit) parts.push(fill(tpl.firstVisitText));
  return parts;
}
