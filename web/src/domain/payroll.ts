/**
 * Расчёт зарплаты (ЗП). Формул в коде нет: управляющая собирает схему должности из правил, а этот файл
 * только считает по ним. Все суммы — до вычета НДФЛ. Это управленческий расчёт, а не бухгалтерия:
 * отпускные, больничные, налоги и взносы сюда не входят.
 */
import { isMoneyMetric, KPI_LABEL, type KpiMetric } from './doctorKpi';
import { formatKop } from './money';
import type { Direction } from './pricelist';
import { DIRECTION_LABEL } from './pricelist';
import { cellMinutes, hoursText, type RosterDays } from './roster';
import { type Position, positionText, type StaffMember } from './staff';
import { formatDayMonth, formatMonth } from './time';
import type { Kop, Permission } from './types';

/** «Январь 2027» и «1 января 2027»: месяц хранится как YYYY-MM. */
export const monthName = (month: string) => formatMonth(`${month}-01`).replace(' г.', '');
export const monthStartText = (month: string) => `${formatDayMonth(`${month}-01`)} ${month.slice(0, 4)}`;

/** Чью выручку или визиты берём: врача, врачей в смену ассистента, записанных сотрудником, всей клиники. */
export type PayScope = 'own' | 'assisted' | 'booked' | 'clinic';

/** Норма одного показателя: ниже redBelow — красная зона, от greenFrom — зелёная, между ними жёлтая. */
export interface PayKpiItem {
  metric: KpiMetric;
  /** Доля показателя в общем коэффициенте. Веса делятся на свою сумму. */
  weight: number;
  /** Доля от 0 до 1 или копейки, как у самого показателя. */
  redBelow: number;
  greenFrom: number;
}
/** Поправочный коэффициент к проценту. В зелёной зоне он всегда 1. */
export interface PayKpi {
  red: number;
  yellow: number;
  items: PayKpiItem[];
}

export type PayRule =
  /** Оклад за месяц, полностью отработанный по норме. */
  | { kind: 'salary'; amountKop: Kop }
  | { kind: 'hour'; rateKop: Kop }
  /** shift — каждый интервал табеля, day — каждый рабочий день. */
  | { kind: 'shift'; rateKop: Kop; per: 'shift' | 'day' }
  | {
      kind: 'percent';
      scope: 'own' | 'assisted' | 'clinic';
      /** paid — оплаченная часть услуг, rendered — оказанные услуги. */
      money: 'paid' | 'rendered';
      percent: number;
      /** Ступени: с этой выручки месяца процент действует на всю сумму. До первой ступени — percent. */
      steps?: { fromKop: Kop; percent: number }[];
      /** Процент умножается на коэффициент показателей врача. */
      kpi?: PayKpi;
      /** Направления со своим процентом. */
      byDirection?: Partial<Record<Direction, number>>;
      /** Вычесть затраты на лабораторию из ортопедии до начисления процента. */
      minusLab?: boolean;
    }
  | { kind: 'visit'; scope: 'own' | 'assisted' | 'booked'; rateKop: Kop; firstOnly: boolean }
  /** Премия, если выручка месяца не меньше порога. */
  | { kind: 'bonus'; scope: 'own' | 'assisted' | 'clinic'; fromKop: Kop; amountKop: Kop };
export type PayRuleKind = PayRule['kind'];

export interface PayScheme {
  /** Зарплата через систему не начисляется: собственник, бухгалтер на аутсорсе. Правил при этом нет. */
  unpaid?: true;
  rules: PayRule[];
  /** Начислено не меньше этой суммы за полностью отработанный график. */
  guaranteeKop?: Kop;
  /** Минимум только на первый календарный месяц работы. */
  guaranteeFirstMonth?: true;
  /** Полный месяц в часах для оклада и гарантии. Пусто — часы утверждённого графика. */
  normHours?: number;
}

export const RULE_LABEL: Record<PayRuleKind, string> = {
  salary: 'Оклад',
  hour: 'Ставка за час',
  shift: 'Ставка за смену',
  percent: 'Процент от выручки',
  visit: 'Сумма за визит',
  bonus: 'Премия за выручку',
};
export const SCOPE_LABEL: Record<PayScope, string> = {
  own: 'свои пациенты',
  assisted: 'врачи в смену ассистента',
  booked: 'записал этот сотрудник',
  clinic: 'вся клиника',
};

/** Кому правило подходит: у санитарки нет своей выручки, а у врача нет «врачей в его смену». */
export const scopesFor = (position: Position, kind: PayRuleKind): PayScope[] => {
  const own: PayScope[] = position === 'doctor' ? ['own'] : position === 'assistant' ? ['assisted'] : [];
  if (kind === 'percent' || kind === 'bonus') return [...own, 'clinic'];
  if (kind === 'visit') return position === 'admin' || position === 'operator' ? ['booked'] : own;
  return [];
};
export const rulesFor = (position: Position): PayRuleKind[] =>
  (Object.keys(RULE_LABEL) as PayRuleKind[]).filter((k) => ['salary', 'hour', 'shift'].includes(k) || scopesFor(position, k).length > 0);

export function newRule(kind: PayRuleKind, position: Position): PayRule {
  const scope = scopesFor(position, kind)[0];
  switch (kind) {
    case 'salary':
      return { kind, amountKop: 0 };
    case 'hour':
      return { kind, rateKop: 0 };
    case 'shift':
      return { kind, rateKop: 0, per: 'shift' };
    case 'percent':
      return { kind, scope: scope as 'own', money: 'paid', percent: 0 };
    case 'visit':
      return { kind, scope: scope as 'own', rateKop: 0, firstOnly: scope === 'booked' };
    case 'bonus':
      return { kind, scope: scope as 'own', fromKop: 0, amountKop: 0 };
  }
}

const percentText = (n: number) => `${String(n).replace('.', ',')}\u00a0%`;
const directionsOf = (r: Extract<PayRule, { kind: 'percent' }>) => Object.entries(r.byDirection ?? {}) as [Direction, number][];

export function ruleText(r: PayRule): string {
  switch (r.kind) {
    case 'salary':
      return `Оклад ${formatKop(r.amountKop)}`;
    case 'hour':
      return `${formatKop(r.rateKop)} за час`;
    case 'shift':
      return `${formatKop(r.rateKop)} за ${r.per === 'day' ? 'рабочий день' : 'смену'}`;
    case 'percent': {
      const special = directionsOf(r).map(([d, p]) => `${DIRECTION_LABEL[d].toLowerCase()} ${percentText(p)}`);
      const steps = (r.steps ?? []).map((x) => `от ${formatKop(x.fromKop)} ${percentText(x.percent)}`);
      const kpi = r.kpi ? `; коэффициент: ${r.kpi.items.map((x) => KPI_LABEL[x.metric].toLowerCase()).join(', ')}` : '';
      return `${percentText(r.percent)} от ${r.money === 'paid' ? 'оплаченных' : 'оказанных'} услуг (${SCOPE_LABEL[r.scope]})${steps.length ? `; ${steps.join(', ')}` : ''}${kpi}${special.length ? `; ${special.join(', ')}` : ''}${r.minusLab ? '; минус лаборатория' : ''}`;
    }
    case 'visit':
      return `${formatKop(r.rateKop)} за ${r.firstOnly ? 'первичный визит' : 'визит'} (${SCOPE_LABEL[r.scope]})`;
    case 'bonus':
      return `Премия ${formatKop(r.amountKop)} при выручке от ${formatKop(r.fromKop)} (${SCOPE_LABEL[r.scope]})`;
  }
}
export const schemeText = (s: PayScheme) =>
  s.unpaid
    ? ['Зарплата не начисляется']
    : [...s.rules.map(ruleText), ...(s.guaranteeKop ? [`Не меньше ${formatKop(s.guaranteeKop)} за ${s.guaranteeFirstMonth ? 'первый месяц работы' : 'месяц'}`] : []), ...(s.normHours ? [`Норма ${hoursText(s.normHours * 60)} ч в месяц`] : [])];

/** Новый коэффициент: нормы пустые, их вносит управляющая. */
export const newKpiItem = (metric: KpiMetric): PayKpiItem => ({ metric, weight: 1, redBelow: 0, greenFrom: 0 });

function kpiProblem(k: PayKpi): string | null {
  if (k.items.length === 0) return 'Показатели: выберите хотя бы один.';
  if (![k.red, k.yellow].every((n) => n >= 0 && n <= 1) || k.red > k.yellow) return 'Показатели: коэффициент красной зоны не больше жёлтой, оба от 0 до 100 %.';
  for (const x of k.items) {
    const name = `«${KPI_LABEL[x.metric]}»`;
    if (!(x.weight > 0)) return `${name}: укажите вес больше нуля.`;
    if (!(x.greenFrom > 0) || !(x.redBelow >= 0) || x.redBelow > x.greenFrom) return `${name}: укажите нормы, граница красной зоны не выше зелёной.`;
    if (!isMoneyMetric(x.metric) && x.greenFrom > 1) return `${name}: норма не больше 100 %.`;
  }
  return null;
}

const isPercent = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100;
/** Первая ошибка схемы. Те же правила проверяют экран и сервер. */
export function schemeProblem(s: PayScheme, position: Position): string | null {
  if (s.unpaid) return s.rules.length > 0 ? 'Зарплата не начисляется, поэтому уберите правила.' : null;
  if (s.rules.length === 0) return 'Добавьте хотя бы одно правило.';
  for (const r of s.rules) {
    const name = `«${RULE_LABEL[r.kind]}»`;
    if (!rulesFor(position).includes(r.kind)) return `Правило ${name} не подходит этой должности.`;
    if ('scope' in r && !scopesFor(position, r.kind).includes(r.scope)) return `${name}: выберите, чьи визиты считать.`;
    if ('amountKop' in r && !(r.amountKop > 0)) return `${name}: укажите сумму.`;
    if ('rateKop' in r && !(r.rateKop > 0)) return `${name}: укажите ставку.`;
    if (r.kind === 'bonus' && !(r.fromKop > 0)) return `${name}: укажите порог выручки.`;
    if (r.kind === 'percent') {
      const all = [r.percent, ...directionsOf(r).map(([, p]) => p)];
      if (!all.every(isPercent)) return `${name}: процент от 0 до 100.`;
      if (!all.some((p) => p > 0)) return `${name}: укажите процент.`;
      const steps = r.steps ?? [];
      if (!steps.every((x, i) => x.fromKop > (steps[i - 1]?.fromKop ?? 0) && isPercent(x.percent))) return `${name}: ступени идут по возрастанию выручки, процент от 0 до 100.`;
      if (r.kpi && r.scope !== 'own') return `${name}: показатели есть только у врача и его пациентов.`;
      const kpi = r.kpi && kpiProblem(r.kpi);
      if (kpi) return kpi;
    }
  }
  const kinds = s.rules.map((r) => r.kind);
  if (kinds.filter((k) => k === 'salary').length > 1) return 'Оклад может быть только один.';
  if (s.guaranteeKop !== undefined && !(s.guaranteeKop > 0)) return 'Проверьте гарантированный минимум.';
  if (s.normHours !== undefined && !(s.normHours > 0 && s.normHours <= 744)) return 'Проверьте норму часов в месяц.';
  return null;
}

/** На что не запрещаем, но предупреждаем при настройке. */
export function schemeWarnings(s: PayScheme): string[] {
  const out: string[] = [];
  if (s.unpaid) return out;
  const time = s.rules.filter((r) => ['salary', 'hour', 'shift'].includes(r.kind)).length;
  if (time > 1) out.push('Одно и то же время оплачивается дважды: в схеме несколько правил за отработанное время.');
  const scopes = s.rules.flatMap((r) => (r.kind === 'percent' ? [r.scope] : []));
  for (const r of s.rules) if (r.kind === 'percent' && r.steps?.some((x, i) => x.percent < (r.steps![i - 1]?.percent ?? r.percent))) out.push('На одной из ступеней процент ниже, чем до неё: врачу станет невыгодно её достигать.');
  if (new Set(scopes).size < scopes.length) out.push('Два процента считаются от одной и той же выручки.');
  if (time === 0 && !s.guaranteeKop) out.push('Нет оплаты за время и гарантированного минимума: в пустой месяц начислится 0 ₽.');
  if (s.rules.some((r) => r.kind === 'percent' && r.money === 'rendered')) out.push('Процент от оказанных услуг начислится и с неоплаченных: клиника платит раньше, чем получила деньги.');
  return out;
}

/** Услуга, с которой считается процент. Поправка к прошлому месяцу приходит отдельной строкой со знаком. */
export interface PayServiceFact {
  direction?: Direction;
  paidKop: Kop;
  renderedKop: Kop;
  /** Услуга прошлого месяца: доплата долга или возврат после утверждения того расчёта. */
  late?: boolean;
}

/** Всё, что известно о работе сотрудника за месяц. */
export interface PayFacts {
  plan: RosterDays;
  /** Табель; для незакончившегося месяца — только прошедшие дни. */
  days: RosterDays;
  services: Partial<Record<PayScope, PayServiceFact[]>>;
  visits: Partial<Record<PayScope, { first: boolean }[]>>;
  /** Показатели врача. */
  kpi?: Record<KpiMetric, number | null>;
  /** В этом месяце у сотрудника первые смены. */
  firstMonth?: boolean;
  labKop: Kop;
}

export interface PayLine {
  label: string;
  /** Как получилась сумма. */
  detail: string;
  amountKop: Kop;
  /** Из чего сложился коэффициент показателей. */
  notes?: string[];
}
export interface PayIssue {
  level: 'error' | 'warn';
  text: string;
}

const sum = <T>(list: T[], f: (x: T) => number) => list.reduce((n, x) => n + f(x), 0);

const kpiText = (m: KpiMetric, n: number) => (isMoneyMetric(m) ? formatKop(Math.round(n / 100) * 100) : percentText(Math.round(n * 1000) / 10));
const coefText = (n: number) => String(Math.round(n * 10_000) / 10_000).replace('.', ',');

/** Средний взвешенный коэффициент. Показатель без данных не участвует: врач не виноват, что первичных к нему не записали. */
export function kpiCoef(kpi: PayKpi, values: PayFacts['kpi']): { coef: number; notes: string[]; missing: KpiMetric[] } {
  const known = kpi.items.flatMap((x) => {
    const value = values?.[x.metric] ?? null;
    if (value === null) return [];
    const [zone, k] = value < x.redBelow ? ['красная', kpi.red] : value < x.greenFrom ? ['жёлтая', kpi.yellow] : ['зелёная', 1];
    return [{ x, value, zone, k: k as number }];
  });
  const weight = sum(known, ({ x }) => x.weight);
  return {
    coef: weight > 0 ? sum(known, ({ x, k }) => x.weight * k) / weight : 1,
    notes: known.map(({ x, value, zone, k }) => `${KPI_LABEL[x.metric]} ${kpiText(x.metric, value)}: ${zone} зона, ${coefText(k)}, вес ${percentText(Math.round((x.weight / weight) * 1000) / 10)}`),
    missing: kpi.items.filter((x) => !known.some((y) => y.x === x)).map((x) => x.metric),
  };
}

export function calculatePay(scheme: PayScheme, facts: PayFacts): { lines: PayLine[]; issues: PayIssue[] } {
  const lines: PayLine[] = [];
  const issues: PayIssue[] = [];
  const work = Object.values(facts.days).filter((c) => c.kind === 'work');
  const factMin = sum(work, cellMinutes);
  const planMin = sum(Object.values(facts.plan), cellMinutes);
  const firstPlanned = Object.keys(facts.plan).sort()[0];

  /** Доля месяца, которую человек отработал: по ней уменьшаются оклад и гарантия. */
  const share = (normMin: number, what: string): number => {
    if (normMin === 0) {
      if (factMin > 0) issues.push({ level: 'error', text: `${what}: в утверждённом графике часов нет, долю месяца посчитать не из чего. Укажите в схеме норму часов.` });
      return 0;
    }
    return Math.min(1, factMin / normMin);
  };
  const checkMonthStart = (what: string) => {
    if (!scheme.normHours && firstPlanned && Number(firstPlanned.slice(8)) > 7) issues.push({ level: 'warn', text: `График начинается ${formatDayMonth(firstPlanned)}, а ${what} посчитан как за полный месяц. Если это неверно, задайте в схеме норму часов.` });
  };
  const normMin = scheme.normHours ? scheme.normHours * 60 : planMin;

  for (const r of scheme.rules) {
    const label = RULE_LABEL[r.kind];
    if (r.kind === 'salary') {
      const k = share(normMin, 'Оклад');
      checkMonthStart('оклад');
      if (factMin > normMin && normMin > 0) issues.push({ level: 'warn', text: `Отработано на ${hoursText(factMin - normMin)} ч больше нормы. Оклад за них не растёт: проверьте, не положена ли оплата сверхурочных (ст. 152 ТК РФ).` });
      lines.push({ label, detail: `${formatKop(r.amountKop)} × ${hoursText(factMin)} из ${hoursText(normMin)} ч`, amountKop: Math.round(r.amountKop * k) });
    } else if (r.kind === 'hour') {
      lines.push({ label, detail: `${hoursText(factMin)} ч × ${formatKop(r.rateKop)}`, amountKop: Math.round((factMin / 60) * r.rateKop) });
    } else if (r.kind === 'shift') {
      const n = r.per === 'day' ? work.length : sum(work, (c) => c.shifts.length);
      lines.push({ label: r.per === 'day' ? 'Ставка за день' : label, detail: `${r.per === 'day' ? 'Дней' : 'Смен'}: ${n} × ${formatKop(r.rateKop)}`, amountKop: n * r.rateKop });
    } else if (r.kind === 'percent') {
      percentLines(r, facts, lines, issues);
    } else if (r.kind === 'visit') {
      const n = (facts.visits[r.scope] ?? []).filter((v) => !r.firstOnly || v.first).length;
      lines.push({ label: r.firstOnly ? 'За первичные визиты' : 'За визиты', detail: `Визитов: ${n} × ${formatKop(r.rateKop)}`, amountKop: n * r.rateKop });
    } else {
      const revenue = sum((facts.services[r.scope] ?? []).filter((x) => !x.late), (x) => x.renderedKop);
      const hit = revenue >= r.fromKop;
      lines.push({ label, detail: `Выручка ${formatKop(revenue)} из ${formatKop(r.fromKop)}, порог ${hit ? 'выполнен' : 'не выполнен'}`, amountKop: hit ? r.amountKop : 0 });
    }
  }

  if (scheme.guaranteeKop && (!scheme.guaranteeFirstMonth || facts.firstMonth)) {
    const floor = Math.round(scheme.guaranteeKop * share(normMin, 'Гарантированный минимум'));
    const earned = sum(lines, (l) => l.amountKop);
    if (earned < floor) {
      checkMonthStart('гарантированный минимум');
      lines.push({ label: 'Доплата до минимума', detail: `Гарантия ${formatKop(floor)}, начислено ${formatKop(earned)}`, amountKop: floor - earned });
    }
  }
  return { lines, issues };
}

/** Направление со своим процентом идёт отдельной строкой, если по нему были услуги. Поправки прошлых месяцев — тоже отдельно. */
function percentLines(r: Extract<PayRule, { kind: 'percent' }>, facts: PayFacts, lines: PayLine[], issues: PayIssue[]) {
  const what = r.money === 'paid' ? 'оплачено' : 'оказано';
  const base = (x: PayServiceFact) => (r.money === 'paid' ? x.paidKop : x.renderedKop);
  const own = (d?: Direction) => (d ? r.byDirection?.[d] : undefined);
  const services = facts.services[r.scope] ?? [];
  const now = services.filter((x) => !x.late);
  // Ступень выбирается по всей выручке месяца. Поправки прошлых месяцев её не сдвигают.
  const reached = sum(now, base);
  const rate = (r.steps ?? []).filter((x) => x.fromKop <= reached).at(-1)?.percent ?? r.percent;
  const kpi = r.kpi && kpiCoef(r.kpi, facts.kpi);
  const coef = kpi?.coef ?? 1;
  if (kpi && kpi.missing.length > 0 && reached > 0) issues.push({ level: 'warn', text: `Нет данных для показателей: ${kpi.missing.map((m) => KPI_LABEL[m].toLowerCase()).join(', ')}. Коэффициент посчитан без них.` });
  const times = kpi ? ` × коэффициент ${coefText(coef)}` : '';
  const add = (name: string, baseKop: Kop, percent: number, notes?: string[]) =>
    lines.push({ label: `Процент: ${name}`, detail: `${SCOPE_LABEL[r.scope]}, ${what} ${formatKop(baseKop)} × ${percentText(percent)}${times}`, amountKop: Math.round(((baseKop * percent) / 100) * coef), ...(notes?.length && { notes }) });

  const common = now.filter((x) => own(x.direction) === undefined);
  const special = directionsOf(r);
  add(special.length > 0 ? 'остальные услуги' : 'все услуги', sum(common, base), rate, kpi?.notes);
  for (const [d, p] of special) {
    const list = now.filter((x) => x.direction === d);
    if (list.length > 0) add(DIRECTION_LABEL[d].toLowerCase(), sum(list, base), p);
  }

  const late = services.filter((x) => x.late && base(x) !== 0);
  if (late.length > 0) {
    const lateKop = sum(late, base);
    lines.push({
      label: 'Процент: поправка за прошлые месяцы',
      detail: `${SCOPE_LABEL[r.scope]}, оплаченные долги и возвраты: ${formatKop(lateKop)}`,
      amountKop: Math.round(sum(late, (x) => (base(x) * (own(x.direction) ?? rate) * coef) / 100)),
    });
  }
  if (r.minusLab && facts.labKop > 0) {
    const p = own('ortho') ?? rate;
    lines.push({ label: 'Лаборатория', detail: `Затраты ${formatKop(facts.labKop)} × ${percentText(p)}${times}`, amountKop: -Math.round(((facts.labKop * p) / 100) * coef) });
  }
}

/**
 * Кто и в каком порядке проверяет расчёт (ЗП-05). Порядок предложен аналитиком: сначала тот, кто знает работу
 * людей, затем правила и удержания, последним — тот, чьи это деньги.
 */
export const PAY_STEPS = [
  { key: 'manager', permission: 'payroll.manage', label: 'Управляющий', action: 'Отправить на проверку', checks: 'Табель без пропусков, внесены премии, удержания и затраты на лабораторию.' },
  { key: 'accountant', permission: 'payroll.check', label: 'Бухгалтер', action: 'Подтвердить расчёт', checks: 'У премий и удержаний есть основание, учтены больничные и отпуска, схемы совпадают с трудовыми договорами.' },
  { key: 'owner', permission: 'payroll.approve', label: 'Руководитель', action: 'Утвердить расчёт', checks: 'Общая сумма, личные условия и зарплата управляющего.' },
] as const satisfies { key: string; permission: Permission; label: string; action: string; checks: string }[];
export type PayStepKey = (typeof PAY_STEPS)[number]['key'];

/** Ручные суммы месяца. Лаборатория уменьшает базу процента, остальные меняют итог. */
export const ADJUSTMENTS = { bonus: 'Премия', deduction: 'Удержание', lab: 'Затраты на лабораторию' } as const;
export type AdjustmentKind = keyof typeof ADJUSTMENTS;

/**
 * Кому назначена схема: врачам одной специализации («position:doctor:хирург»), должности («position:admin»), «другой должности» по её названию
 * («position:other:Санитарка») или одному сотруднику («employee:…»).
 */
export type PayTarget = `position:${string}` | `employee:${string}`;
type Holder = Pick<StaffMember, 'position' | 'jobTitle' | 'specialty'>;
export const positionTarget = (e: Holder): PayTarget =>
  e.position === 'other' ? `position:other:${e.jobTitle ?? ''}` : e.position === 'doctor' ? `position:doctor:${e.specialty ?? ''}` : `position:${e.position}`;
export const employeeTarget = (id: string): PayTarget => `employee:${id}`;
export const positionName = (e: Holder) => positionText(e);

/** Схема действует с первого числа месяца. Прошлые версии не меняются. null — личные условия отменены. */
export interface PaySchemeVersion {
  from: string;
  scheme: PayScheme | null;
  who: string;
}
/** Версия, которая действует в этом месяце. */
export const versionFor = (versions: PaySchemeVersion[], month: string) =>
  versions.filter((v) => v.from <= month).sort((a, b) => b.from.localeCompare(a.from))[0];
