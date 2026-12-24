import type { Report } from './reports';
import { DIRECTION_LABEL, type Direction, type ImportRow, KIND_LABEL, type PricelistService, parsePrice, type ServiceCategory } from './pricelist';
import type { Diagnosis, IdsKind } from './types';

/**
 * Разбор файлов прейскуранта (ПРС-03) и МКБ-10 (ДНВ-03). Здесь только чтение ячеек:
 * что создать, что изменить и где ошибка, решает сервер.
 */
export type FileCell = string | number | boolean | Date | null | undefined;

type Column = 'code' | 'category' | 'direction' | 'name' | 'price' | 'duration' | 'nmu' | 'kind' | 'specialty' | 'consultation' | 'summary' | 'includes' | 'note';

/** Заголовки нашей выгрузки (первые) и файла клиники «Услуги доступка». */
const HEADERS: Record<Column, string[]> = {
  code: ['код', 'код услуги'],
  category: ['раздел', 'категория'],
  direction: ['направление'],
  name: ['название', 'название услуги', 'наименование', 'наименование услуги', 'услуга'],
  price: ['цена', 'цена, ₽', 'цена, руб', 'стоимость'],
  duration: ['длительность, мин', 'длительность', 'время на услугу'],
  nmu: ['код нму', 'нму'],
  kind: ['вид вмешательства'],
  specialty: ['специализация'],
  consultation: ['консультация'],
  summary: ['кратко для пациента', 'что входит в стоимость кратко'],
  includes: ['состав', 'что входит', 'что входит в стоимость подробно'],
  note: ['подсказка врачу', 'комментарий'],
};
/** В файле клиники состав бывает только в столбце «кратко», а в «подробно» попадают записи для лаборатории. */
const CLINIC_DETAILS = 'что входит в стоимость подробно';

export interface ParsedPricelist {
  rows: ImportRow[];
  /** Ячейки, которые нельзя прочитать. С ними файл не загружается. */
  problems: { row: number; text: string }[];
  /** Что программа решила сама: управляющая должна проверить. */
  remarks: { row: number; name: string; text: string }[];
  /** Заполненные столбцы, которые программа не знает. */
  ignored: string[];
}

const norm = (c: FileCell) => (c === null || c === undefined ? '' : String(c)).replace(/\s+/g, ' ').trim();
const linesOf = (c: FileCell) =>
  String(c ?? '')
    .split(/\r?\n/)
    .map((x) => x.replace(/^\s*[•*–-]\s*/, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
const capital = (x: string) => x[0]!.toUpperCase() + x.slice(1);
const byLabel = <T extends string>(labels: Record<T, string>, v: string) => (Object.keys(labels) as T[]).find((k) => labels[k].toLowerCase() === v.toLowerCase());

/** «ДМ - 2 шт, коронка, абатмент ?», «кламмер литой - 6000р»: заказ-наряд лаборатории, а не состав для пациента. */
const isLabNote = (c: FileCell) => {
  const lines = linesOf(c);
  return lines.length === 1 && (/\?|\d{4}/.test(lines[0]!) || /(^|[^а-яё])дм([^а-яё]|$)/i.test(lines[0]!));
};

export function parsePricelist(sheet: FileCell[][]): ParsedPricelist {
  const none: ParsedPricelist = { rows: [], problems: [], remarks: [], ignored: [] };
  const find = (text: string) => (Object.keys(HEADERS) as Column[]).find((k) => HEADERS[k].includes(text.toLowerCase()));
  // Над таблицей бывает заголовок документа, поэтому строку с названиями столбцов ищем.
  const headerAt = sheet.findIndex((r) => r.filter((c) => find(norm(c))).length >= 2 && r.some((c) => find(norm(c)) === 'name'));
  if (headerAt < 0) return { ...none, problems: [{ row: 1, text: 'Не найдены столбцы. Нужны как минимум «Название» и «Раздел».' }] };

  const header = sheet[headerAt]!.map(norm);
  const at = new Map<Column, number>();
  const problems: ParsedPricelist['problems'] = [];
  header.forEach((h, i) => {
    const col = find(h);
    if (!col) return;
    if (at.has(col)) problems.push({ row: headerAt + 1, text: `Два столбца с одним смыслом: «${header[at.get(col)!]}» и «${h}».` });
    else at.set(col, i);
  });
  const body = sheet.slice(headerAt + 1);
  const ignored = header.filter((h, i) => h && !find(h) && body.some((r) => norm(r[i])));
  const clinicFile = header.some((h) => h.toLowerCase() === CLINIC_DETAILS);

  const rows: ImportRow[] = [];
  const remarks: ParsedPricelist['remarks'] = [];
  body.forEach((cells, i) => {
    if (cells.every((c) => !norm(c))) return;
    const row = headerAt + 2 + i;
    const cell = (c: Column) => (at.has(c) ? cells[at.get(c)!] : undefined);
    const text = (c: Column) => norm(cell(c)) || undefined;
    const bad = (t: string) => void problems.push({ row, text: t });
    const out: ImportRow = { row, code: text('code'), name: text('name'), category: text('category'), nmuCode: text('nmu'), specialty: text('specialty')?.toLowerCase(), doctorNote: text('note') };
    const remark = (t: string) => void remarks.push({ row, name: out.name ?? out.code ?? '', text: t });

    const price = cell('price');
    if (norm(price)) {
      // Формула даёт 4950.000000000001: это 4950. Настоящие дробные копейки молча не округляем.
      out.priceKop = price instanceof Date ? undefined : parsePrice(typeof price === 'number' ? String(Number(price.toFixed(6))) : norm(price));
      if (out.priceKop === undefined) bad(`Цена «${norm(price)}» не читается. Нужно число в рублях.`);
    }
    const duration = text('duration');
    if (duration) {
      const m = /^(\d{1,3})( ?мин\.?)?$/i.exec(duration);
      if (m) out.durationMin = Number(m[1]);
      else bad(`Длительность «${duration}» не читается. Нужно число минут.`);
    }
    const kind = text('kind');
    if (kind) {
      out.idsKind = byLabel<IdsKind>(KIND_LABEL, kind);
      if (!out.idsKind) bad(`Вид вмешательства «${kind}» неизвестен. Варианты: ${Object.values(KIND_LABEL).join(', ')}.`);
    }
    const direction = text('direction');
    if (direction) {
      out.direction = byLabel<Direction>(DIRECTION_LABEL, direction);
      if (!out.direction) bad(`Направление «${direction}» неизвестно. Варианты: ${Object.values(DIRECTION_LABEL).join(', ')}.`);
    }
    const consultation = text('consultation')?.toLowerCase();
    if (consultation) {
      if (['да', 'true', '1'].includes(consultation)) out.consultation = true;
      else if (['нет', 'false', '0'].includes(consultation)) out.consultation = false;
      else bad(`Консультация: «да» или «нет», а не «${consultation}».`);
    } else if (/консультация/i.test(out.name ?? '') && clinicFile) {
      remark('Похоже на консультацию. Отметьте признак в карточке: без него услугу нельзя оказать без плана лечения.');
    }

    const summaryLines = linesOf(cell('summary'));
    let includes = linesOf(cell('includes'));
    let summary = summaryLines.join(', ') || undefined;
    if (clinicFile) {
      const lab = isLabNote(cell('includes'));
      if (lab) includes = [];
      if (includes.length === 0 && summaryLines.length > 1) {
        // Состав списком записан в столбце «кратко».
        includes = summaryLines;
        summary = undefined;
      } else if (includes.length === 0 && summary) {
        includes = summary.split(',').map((x) => x.trim()).filter(Boolean).map(capital);
        remark(lab ? 'В «подробно» запись для лаборатории, пациенту она не нужна. Состав взят из «кратко».' : 'Подробного состава нет, взят из «кратко».');
      } else if (lab) {
        remark('В «подробно» запись для лаборатории, она не загружена. Состав пустой.');
      }
    }
    if (summary) out.summary = summary;
    if (includes.length) out.includes = includes;
    rows.push(out);
  });
  if (rows.length === 0 && problems.length === 0) problems.push({ row: headerAt + 1, text: 'Под заголовками нет ни одной услуги.' });
  return { rows, problems, remarks, ignored };
}

/** Выгрузка с теми же столбцами, что понимает загрузка: скачать, заполнить, загрузить обратно. */
export function pricelistSheet(services: PricelistService[], categories: ServiceCategory[], date: string): Report {
  const cat = new Map(categories.map((c) => [c.id, c]));
  return {
    name: 'revenue',
    title: 'Прейскурант',
    period: `Цены на ${date}. Пустая ячейка при загрузке ничего не меняет.`,
    kpis: [],
    notes: [],
    sections: [
      {
        title: 'Услуги',
        columns: [
          { label: 'Код', kind: 'text' },
          { label: 'Раздел', kind: 'text' },
          { label: 'Направление', kind: 'text' },
          { label: 'Название', kind: 'text' },
          { label: 'Цена, ₽', kind: 'money' },
          { label: 'Длительность, мин', kind: 'int' },
          { label: 'Код НМУ', kind: 'text' },
          { label: 'Вид вмешательства', kind: 'text' },
          { label: 'Специализация', kind: 'text' },
          { label: 'Консультация', kind: 'text' },
          { label: 'Кратко для пациента', kind: 'text' },
          { label: 'Состав', kind: 'text' },
          { label: 'Подсказка врачу', kind: 'text' },
        ],
        rows: services
          .filter((s) => s.state !== 'archived')
          .map((s) => {
            const c = cat.get(s.categoryId);
            return [
              s.code ?? null,
              c?.name ?? null,
              c?.direction ? DIRECTION_LABEL[c.direction] : null,
              s.name,
              s.priceKop ?? null,
              s.durationMin ?? null,
              s.nmuCode ?? null,
              s.idsKind ? KIND_LABEL[s.idsKind] : null,
              s.specialty ?? null,
              s.consultation ? 'да' : 'нет',
              s.summary ?? null,
              s.includes.join('\n') || null,
              s.doctorNote ?? null,
            ];
          }),
      },
    ],
  };
}

// ------------------------------------------------------------------ МКБ-10

/** ДНВ-03: раздел K00–K14 и четыре кода из других классов. */
export const DENTAL_ICD10 = /^(K0\d|K1[0-4])(\.\d)?$|^(Z01\.2|Z46\.3|S02\.5|S03\.2)$/;

export type Icd10Row = Diagnosis & { active: boolean };

/** Файл НСИ Минздрава содержит весь МКБ-10, из него берётся только стоматологический раздел. */
export function parseIcd10(sheet: FileCell[][]): { rows: Icd10Row[]; problem?: string } {
  const CODE = ['mkb_code', 'код', 'код мкб-10', 'код мкб'];
  const NAME = ['mkb_name', 'название', 'наименование', 'наименование мкб-10'];
  const has = (r: FileCell[], names: string[]) => r.findIndex((c) => names.includes(norm(c).toLowerCase()));
  const headerAt = sheet.findIndex((r) => has(r, CODE) >= 0 && has(r, NAME) >= 0);
  if (headerAt < 0) return { rows: [], problem: 'Не найдены столбцы с кодом (MKB_CODE) и названием (MKB_NAME).' };
  const [code, name, actual] = [has(sheet[headerAt]!, CODE), has(sheet[headerAt]!, NAME), has(sheet[headerAt]!, ['actual', 'актуальность'])];
  const rows = new Map<string, Icd10Row>();
  for (const r of sheet.slice(headerAt + 1)) {
    const c = norm(r[code]).toUpperCase().replace('К', 'K');
    const title = norm(r[name]);
    if (!DENTAL_ICD10.test(c) || !title) continue;
    const active = actual < 0 || !['0', 'false', 'нет'].includes(norm(r[actual]).toLowerCase());
    // В файле бывает и старая, и действующая запись одного кода: нужна действующая.
    if (!rows.get(c)?.active) rows.set(c, { code: c, name: title, active });
  }
  return rows.size ? { rows: [...rows.values()] } : { rows: [], problem: 'В файле нет кодов K00–K14.' };
}
