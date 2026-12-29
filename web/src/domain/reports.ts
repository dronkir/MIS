import type { Permission } from './types';

/**
 * Отчёты (ОТЧ-01…06). Сервер отдаёт их в одном табличном виде, поэтому экран и выгрузка в Excel
 * всегда показывают одни и те же цифры, а новый отчёт не требует новой страницы.
 */
export type ReportName = 'revenue' | 'load' | 'visits' | 'plan' | 'shift' | 'debtors' | 'my-output' | 'materials' | 'doctor-kpi';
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

/** Кому какой отчёт виден: нужно хотя бы одно право из списка. Порядок — порядок вкладок. */
export const REPORTS: { name: ReportName; label: string; anyOf: Permission[] }[] = [
  { name: 'my-output', label: 'Моя выработка', anyOf: ['report.own.view'] },
  { name: 'revenue', label: 'Выручка', anyOf: ['report.clinic.view'] },
  { name: 'plan', label: 'План и факт', anyOf: ['report.clinic.view'] },
  { name: 'doctor-kpi', label: 'Показатели врачей', anyOf: ['report.clinic.view'] },
  { name: 'load', label: 'Загрузка', anyOf: ['report.clinic.view'] },
  { name: 'visits', label: 'Визиты и пациенты', anyOf: ['report.clinic.view'] },
  // Деньги смены и долги видит тот, кто принимает оплату; прошлые смены — только с правом на отчёты клиники.
  { name: 'shift', label: 'Касса за смену', anyOf: ['payment.create'] },
  { name: 'debtors', label: 'Должники и авансы', anyOf: ['payment.create'] },
  { name: 'materials', label: 'Расход материалов', anyOf: ['materials.manage'] },
];

export const reportsFor = (can: (p: Permission) => boolean) => REPORTS.filter((r) => r.anyOf.some(can));
