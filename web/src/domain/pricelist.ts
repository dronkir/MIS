import type { IdsKind, Kop } from './types';

/** Прейскурант (ПРС). Черновик → действует → архив: ничего не удаляется. */
export type ServiceState = 'draft' | 'active' | 'archived';
export const STATE_LABEL: Record<ServiceState, string> = { active: 'Действует', draft: 'Черновик', archived: 'В архиве' };

/** Направления клиники (ТЗ, раздел 1). Нужны отчёту по выручке. */
export type Direction = 'therapy' | 'surgery' | 'implant' | 'ortho' | 'hygiene';
export const DIRECTION_LABEL: Record<Direction, string> = { therapy: 'Терапия', surgery: 'Хирургия', implant: 'Имплантация', ortho: 'Ортопедия', hygiene: 'Гигиена' };

export const KIND_LABEL: Record<IdsKind, string> = { therapy: 'Терапия', endo: 'Эндодонтия', ortho: 'Ортопедия', surgery: 'Хирургия', hygiene: 'Гигиена' };

export interface ServiceCategory {
  id: string;
  name: string;
  direction?: Direction;
}

export interface ServicePrice {
  from: string;
  priceKop: Kop;
  who?: string;
}

/** Поля, которые правит управляющая. Цена меняется отдельно, с датой. */
export interface ServiceInput {
  code?: string;
  name: string;
  categoryId: string;
  nmuCode?: string;
  durationMin?: number;
  idsKind?: IdsKind;
  specialty?: string;
  consultation: boolean;
  summary?: string;
  doctorNote?: string;
  includes: string[];
}

export interface PricelistService extends ServiceInput {
  id: string;
  version: number;
  state: ServiceState;
  /** Цена на сегодня. */
  priceKop?: Kop;
  /** История и будущие цены, поздние сверху. */
  prices: ServicePrice[];
  /** Без чего услугу нельзя включить. */
  missing: string[];
  /** Включить можно, но данных не хватает для отчётов и документов. */
  warnings: string[];
}

/** Строка файла. Пустая ячейка не передаётся и ничего не стирает. */
export interface ImportRow extends Partial<Omit<ServiceInput, 'categoryId'>> {
  row: number;
  category?: string;
  direction?: Direction;
  priceKop?: Kop;
}

export interface ImportResult {
  rows: { row: number; name: string; action: 'create' | 'update' | 'same' | 'error'; notes: string[] }[];
  newCategories: string[];
}

/** Без чего услугу нельзя записать, оказать и пробить в чеке. */
export function missingOf(s: Pick<ServiceInput, 'code' | 'durationMin' | 'idsKind'>, priceKop: Kop | undefined): string[] {
  return [!s.code && 'код', priceKop === undefined && 'действующая цена', s.durationMin === undefined && 'длительность', !s.idsKind && 'вид вмешательства'].filter((x) => x !== false);
}

/** Код номенклатуры: буквы A и B латинские, но с русской раскладки их вводят кириллицей. */
export const cleanNmu = (v: string) => v.trim().toUpperCase().replace('А', 'A').replace('В', 'B');
export const NMU_CODE = /^[AB]\d{2}(\.\d{2,3}){2,4}$/;

/** Цена строкой → копейки. undefined — это не цена. Пустая строка тоже: 0 ₽ пишут явно. */
export function parsePrice(raw: string): Kop | undefined {
  const v = raw.replace(/\s|₽|руб\.?/gi, '').replace(',', '.');
  return /^\d+(\.\d{1,2})?$/.test(v) ? Math.round(Number(v) * 100) : undefined;
}
