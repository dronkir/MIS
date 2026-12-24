import type { FileCell } from '../domain/pricelistFile';
import { ApiError } from './contract';

/** CSV из НСИ: разделитель «;» или «,», кавычки удваиваются, перевод строки внутри кавычек допустим. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const first = src.slice(0, src.search(/[\r\n]|$/));
  const sep = first.includes(';') ? ';' : first.includes('\t') ? '\t' : ',';
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') cell += src[i++];
      else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === sep || ch === '\n') {
      rows.at(-1)!.push(cell);
      cell = '';
      if (ch === '\n') rows.push([]);
    } else if (ch !== '\r') cell += ch;
  }
  rows.at(-1)!.push(cell);
  return rows;
}

/** Первый лист .xlsx или файл .csv в UTF-8 либо Windows-1251. Библиотека грузится, только когда выбран файл. */
export async function readSheet(file: File): Promise<FileCell[][]> {
  if (/\.csv$/i.test(file.name)) {
    const bytes = await file.arrayBuffer();
    try {
      return parseCsv(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      return parseCsv(new TextDecoder('windows-1251').decode(bytes));
    }
  }
  if (!/\.xlsx$/i.test(file.name)) throw new ApiError('VALIDATION', 'Нужен файл .xlsx или .csv. Старый .xls сохраните в Excel как .xlsx.');
  const { readSheet: read } = await import('read-excel-file/browser');
  try {
    return (await read(file)) as FileCell[][];
  } catch {
    throw new ApiError('VALIDATION', 'Файл не открывается. Проверьте, что это книга Excel без пароля.');
  }
}
