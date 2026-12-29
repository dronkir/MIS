/**
 * Показатели врача за месяц (ЗП-08, решение 29.12). Одни и те же цифры видны в отчёте и участвуют в зарплате,
 * поэтому считаются в одном месте.
 */
import type { Iso, Kop } from './types';

export type KpiMetric = 'conversion' | 'redirect' | 'timing' | 'check' | 'hour';
export const KPI_LABEL: Record<KpiMetric, string> = {
  conversion: 'Конверсия',
  redirect: 'Перенаправления',
  timing: 'Тайминг',
  check: 'Средний чек',
  hour: 'Сумма в час',
};
/** Что именно сравнивается с нормой в зарплате. */
export const KPI_HINT: Record<KpiMetric, string> = {
  conversion: 'доля первичных, вернувшихся к этому врачу на платный приём',
  redirect: 'доля первичных, пришедших потом к врачу другой специализации',
  timing: 'доля приёмов, уложившихся в норму времени',
  check: 'выработка на один платный приём',
  hour: 'выработка на час смены по табелю',
};
export const isMoneyMetric = (m: KpiMetric) => m === 'check' || m === 'hour';

/** Состоявшийся приём. */
export interface KpiVisit {
  id: string;
  patientId: string;
  doctorId: string;
  specialty: string;
  start: Iso;
  /** Первый визит пациента в клинику. */
  first: boolean;
  amountKop: Kop;
  /** Время по записи: это норма. */
  planMin: number;
  /** От «Начать приём» до «Завершить приём». Пусто — отметки нет. */
  factMin?: number;
}

export interface PrimaryPatient {
  visit: KpiVisit;
  /** Первый платный повторный визит к этому же врачу. */
  returned?: KpiVisit;
  /** Первый следующий визит к врачу другой специализации. */
  redirected?: KpiVisit;
}

export interface DoctorKpi {
  visits: KpiVisit[];
  primary: PrimaryPatient[];
  /** Приёмы с отметками начала и конца. */
  timed: KpiVisit[];
  planMin: number;
  factMin: number;
  /** Факт к норме: 1 — ровно по записи, 1,2 — на 20 % дольше. */
  pace: number | null;
  amountKop: Kop;
  paidVisits: number;
  workMin: number;
  /** null — посчитать не из чего. Доли от 0 до 1, деньги в копейках. */
  values: Record<KpiMetric, number | null>;
}

const sum = <T>(list: T[], f: (x: T) => number) => list.reduce((n, x) => n + f(x), 0);
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
export const inTime = (v: KpiVisit) => v.factMin !== undefined && v.factMin <= v.planMin;

/** visits — все состоявшиеся приёмы клиники за период: повторный визит мог быть у другого врача. */
export function doctorKpi(doctorId: string, visits: KpiVisit[], workMin: number): DoctorKpi {
  const ordered = [...visits].sort((a, b) => a.start.localeCompare(b.start));
  const own = ordered.filter((v) => v.doctorId === doctorId);
  const primary = own
    .filter((v) => v.first)
    .map((visit): PrimaryPatient => {
      const later = ordered.filter((v) => v.patientId === visit.patientId && v.start > visit.start);
      return { visit, returned: later.find((v) => v.doctorId === doctorId && v.amountKop > 0), redirected: later.find((v) => v.specialty !== visit.specialty) };
    });
  const timed = own.filter((v) => v.factMin !== undefined);
  const planMin = sum(timed, (v) => v.planMin);
  const factMin = sum(timed, (v) => v.factMin!);
  const amountKop = sum(own, (v) => v.amountKop);
  // Бесплатная консультация занизила бы средний чек.
  const paidVisits = own.filter((v) => v.amountKop > 0).length;
  // Средние округляются до рубля, как и средний чек в отчёте «Выручка».
  const check = ratio(amountKop, paidVisits);
  const hour = ratio(amountKop * 60, workMin);
  return {
    visits: own,
    primary,
    timed,
    planMin,
    factMin,
    pace: ratio(factMin, planMin),
    amountKop,
    paidVisits,
    workMin,
    values: {
      conversion: ratio(primary.filter((p) => p.returned).length, primary.length),
      redirect: ratio(primary.filter((p) => p.redirected).length, primary.length),
      timing: ratio(timed.filter(inTime).length, timed.length),
      check: check === null ? null : Math.round(check / 100) * 100,
      hour: hour === null ? null : Math.round(hour / 100) * 100,
    },
  };
}
