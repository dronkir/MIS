import { KPI_LABEL } from './doctorKpi';
import type { Permission } from './types';

/**
 * Отчёты (ОТЧ-01…06). Сервер отдаёт их в одном табличном виде, поэтому экран и выгрузка в Excel
 * всегда показывают одни и те же цифры, а новый отчёт не требует новой страницы.
 */
export type ReportName = 'finance' | 'services' | 'discounts' | 'patients' | 'rating' | 'revenue' | 'load' | 'visits' | 'plan' | 'shift' | 'debtors' | 'my-output' | 'materials' | 'doctor-kpi';
export type ReportBreakdown = 'doctor' | 'service' | 'direction' | 'method' | 'patient' | 'day';

/** text — строка, date — YYYY-MM-DD, money — копейки, int — штуки, percent — доля 0…1, minutes — минуты. */
export type CellKind = 'text' | 'date' | 'money' | 'int' | 'percent' | 'minutes';
/** null — значения нет (например, план не задан): это не ноль. */
export type Cell = string | number | null;

export interface ReportColumn {
  label: string;
  kind: CellKind;
  /** Показать полосу величины рядом с числом. */
  bar?: boolean;
}

export interface ReportSection {
  title: string;
  columns: ReportColumn[];
  rows: Cell[][];
  /** Строки-группы: выделены, под ними расшифровка. По порядку rows. */
  strong?: boolean[];
  /** Порядок строк — часть формы (номера статей, группы): сортировать нельзя. */
  ordered?: boolean;
  total?: Cell[];
  empty?: string;
}

export interface ReportKpi {
  label: string;
  value: Cell;
  kind: CellKind;
  tone?: 'ok' | 'warn';
}

export interface Report {
  name: ReportName;
  title: string;
  /** «01.02.2027 – 08.02.2027» или «Смена № 19, 08.02.2027». */
  period: string;
  kpis: ReportKpi[];
  sections: ReportSection[];
  /** Как посчитано: без этого цифры двух отчётов сравнивают неверно. */
  notes: string[];
  warning?: string;
}

/** Как пользователь настроил таблицу: какие столбцы скрыл и по какому отсортировал. */
export interface SectionLayout {
  hidden?: string[];
  sort?: { label: string; desc: boolean };
}
/** По заголовку таблицы. */
export type ReportLayout = Record<string, SectionLayout>;

/** Столбец с названием строки не скрывается: без него непонятно, к чему относятся цифры. */
export function lockedColumns({ columns, total, ordered }: ReportSection): string[] {
  const at = Math.max(0, total?.findIndex((v) => typeof v === 'string' && v !== '') ?? 0);
  return columns.slice(ordered ? 0 : at, at + 1).map((c) => c.label);
}

const isBlank = (v: Cell) => v === null || v === '';
const compareCells = (a: Cell, b: Cell) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'ru', { numeric: true }));

/** Одна функция для экрана и выгрузки: в Excel уходит то, что видно на экране. */
export function arrangeSection(section: ReportSection, { hidden = [], sort }: SectionLayout = {}): ReportSection {
  const locked = lockedColumns(section);
  const shown = section.columns.map((c) => locked.includes(c.label) || !hidden.includes(c.label));
  const by = section.ordered ? -1 : section.columns.findIndex((c) => c.label === sort?.label);
  // Пустые значения всегда внизу: прочерк не меньше и не больше числа.
  const rows = by < 0 ? section.rows : [...section.rows].sort((a, b) => Number(isBlank(a[by])) - Number(isBlank(b[by])) || (isBlank(a[by]) ? 0 : compareCells(a[by], b[by]) * (sort!.desc ? -1 : 1)));
  const cut = <T>(xs: T[]) => xs.filter((_, i) => shown[i]);
  return { ...section, columns: cut(section.columns), rows: rows.map(cut), total: section.total && cut(section.total) };
}

/** Третья касса: киоск, где пациент платит сам. */
export const KIOSK_REGISTER = { id: 'kiosk', name: 'Терминал самообслуживания' };

/** Отчётов больше, чем помещается в один ряд вкладок, поэтому они разложены по группам. */
export type ReportGroup = 'money' | 'doctors' | 'patients' | 'stock';
export const REPORT_GROUPS: { value: ReportGroup; label: string }[] = [
  { value: 'money', label: 'Деньги' },
  { value: 'doctors', label: 'Врачи' },
  { value: 'patients', label: 'Пациенты и услуги' },
  { value: 'stock', label: 'Материалы' },
];

/** Виды одного отчёта (ReportQuery.view). Первый — по умолчанию. */
export const REPORT_VIEWS: Partial<Record<ReportName, { legend: string; options: { value: string; label: string }[] }>> = {
  finance: { legend: 'Форма отчёта', options: [{ value: 'brief', label: 'Краткий' }, { value: 'full', label: 'Полный' }] },
  services: { legend: 'Вид', options: [{ value: 'summary', label: 'Сводно' }, { value: 'list', label: 'Каждая услуга' }] },
  patients: { legend: 'Показать', options: [{ value: 'all', label: 'Всех' }, { value: 'no-next', label: 'Без следующей записи' }] },
  'doctor-kpi': { legend: 'Показатель', options: [{ value: 'all', label: 'Все' }, ...Object.entries(KPI_LABEL).map(([value, label]) => ({ value, label }))] },
  rating: { legend: 'Места по', options: [{ value: 'total', label: 'Сумме' }, { value: 'hour', label: 'Сумме в час' }] },
};

/** Кому какой отчёт виден: нужно хотя бы одно право из списка. Порядок — порядок вкладок. */
export const REPORTS: { name: ReportName; label: string; group: ReportGroup; anyOf: Permission[] }[] = [
  // В финансовом отчёте есть расходы клиники, поэтому право то же, что у раздела «Финансы».
  { name: 'finance', label: 'Финансовый отчёт', group: 'money', anyOf: ['finance.manage'] },
  { name: 'my-output', label: 'Моя выработка', group: 'doctors', anyOf: ['report.own.view'] },
  { name: 'revenue', label: 'Оказанные / оплаченные', group: 'money', anyOf: ['report.clinic.view'] },
  { name: 'plan', label: 'План и факт', group: 'money', anyOf: ['report.clinic.view'] },
  { name: 'doctor-kpi', label: 'Показатели врачей', group: 'doctors', anyOf: ['report.clinic.view'] },
  { name: 'load', label: 'Загрузка', group: 'doctors', anyOf: ['report.clinic.view'] },
  { name: 'visits', label: 'Визиты и пациенты', group: 'patients', anyOf: ['report.clinic.view'] },
  // Деньги смены видит тот, кто принимает оплату; прошлые смены и список должников — только с правом на отчёты клиники.
  { name: 'shift', label: 'Касса за смену', group: 'money', anyOf: ['payment.create'] },
  { name: 'debtors', label: 'Долги пациентов', group: 'money', anyOf: ['report.clinic.view'] },
  { name: 'discounts', label: 'Скидки', group: 'money', anyOf: ['report.clinic.view'] },
  { name: 'rating', label: 'Рейтинг врачей', group: 'doctors', anyOf: ['report.clinic.view'] },
  { name: 'services', label: 'Оказанные услуги', group: 'patients', anyOf: ['report.clinic.view'] },
  { name: 'patients', label: 'Посетившие пациенты', group: 'patients', anyOf: ['report.clinic.view'] },
  { name: 'materials', label: 'Расход материалов', group: 'stock', anyOf: ['materials.manage'] },
];

export const reportsFor = (can: (p: Permission) => boolean) => REPORTS.filter((r) => r.anyOf.some(can));
