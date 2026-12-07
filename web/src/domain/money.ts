import type { Kop } from './types';

const rub = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2, minimumFractionDigits: 0 });

/** 1240000 → «12 400 ₽». Копейки показываются, только если они есть. */
export function formatKop(kop: Kop): string {
  return `${rub.format(kop / 100)} ₽`;
}

/** «9 000», «9000,50» → 900000 / 900050. Пустая или некорректная строка → 0. */
export function parseRub(input: string): Kop {
  const normalized = input.replace(/[\s ₽]/g, '').replace(',', '.');
  if (!normalized) return 0;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value * 100);
}

export function kopToInput(kop: Kop): string {
  return kop === 0 ? '' : rub.format(kop / 100);
}
