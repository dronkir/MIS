/**
 * Отчёты управляющей (ОТЧ-08…12): финансовый, оказанные услуги, скидки, посетившие пациенты, рейтинг врачей.
 * Выручка, деньги и средний чек считаются так же, как в reportsMock: одна цифра не может отличаться в двух отчётах.
 */
import { amountOf } from '../../domain/appointment';
import { effectOn, EXPENSE_CATEGORIES, FEE_CATEGORY, HOLDING_CATEGORY, INCOME_CATEGORIES, INVESTMENT_CATEGORY, MATERIALS_CATEGORY, type FinAccount, type FinOperation } from '../../domain/finance';
import type { Cell, Report, ReportColumn, ReportSection } from '../../domain/reports';
import { addDays, clinicParts, formatDate, monthEnd, monthStart } from '../../domain/time';
import type { Appointment, Employee, Patient, RenderedService, Service } from '../../domain/types';
import type { ReportQuery } from '../contract';
import type { createDoctorKpiMock } from './doctorKpiMock';
import type { DiscountEntry } from './billingMock';
import { DEMO_NOW, DEMO_TODAY } from './fixtures';

export type DoctorKpiSource = ReturnType<typeof createDoctorKpiMock>['collect'];

type Body = Omit<Report, 'name' | 'period'>;
interface Period {
  from: string;
  to: string;
}

export interface FinanceData {
  /** Раньше этого дня расходы в систему не вносили. */
  startDate: string;
  accounts: FinAccount[];
  /** Вместе с оплатами пациентов, которые система собирает из чеков. */
  operations: FinOperation[];
}

interface Ctx {
  employees: () => Employee[];
  services: () => Service[];
  kpi: DoctorKpiSource;
  data: () => { patients: Patient[]; appointments: Appointment[]; rendered: RenderedService[] };
  debtOf: (patientId: string) => number;
  discounts: () => DiscountEntry[];
  finance: () => FinanceData;
}

/** Строки краткого отчёта из образца клиники, дополненные 30.12, и статьи «Финансов», которые в них собраны. */
export const BRIEF_ROWS: [string, string[]][] = [
  ['Аренда и коммунальные', ['Аренда и коммунальные']],
  ['Выплата заработной платы', ['Зарплата']],
  ['Материалы, инструменты', [MATERIALS_CATEGORY]],
  ['ЗТЛ (лаборатория)', ['Лаборатория']],
  ['Оборудование', ['Оборудование и ремонт']],
  ['Реклама', ['Реклама']],
  ['Услуги сторонних организаций', ['Связь и программы']],
  ['Налоги', ['Налоги и взносы']],
  ['Холдинг', [HOLDING_CATEGORY]],
  ['Эквайринг', [FEE_CATEGORY]],
  ['Прочие', ['Прочее']],
];

const OWNER_PAYOUT = 'Выплата собственнику';
/** Не затраты на работу клиники: в операционный остаток и рентабельность не входят. */
const NOT_COSTS = [OWNER_PAYOUT, INVESTMENT_CATEGORY];
const isCost = (o: FinOperation) => o.kind === 'expense' && !NOT_COSTS.includes(o.category ?? '');

const sum = <T>(list: T[], f: (x: T) => number) => list.reduce((n, x) => n + f(x), 0);
const share = (part: number, whole: number) => (whole > 0 ? part / whole : null);
const col = (label: string, kind: ReportColumn['kind'], bar?: boolean): ReportColumn => ({ label, kind, bar });
const desc = (i: number) => (a: Cell[], b: Cell[]) => Number(b[i]) - Number(a[i]);
const dayOf = (iso: string) => clinicParts(iso).date;
const groupBy = <T>(list: T[], key: (x: T) => string) => {
  const m = new Map<string, T[]>();
  for (const x of list) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  return m;
};

/** Полный месяц сравниваем с прошлым месяцем, любой другой период — с таким же числом дней перед ним. */
export function previousPeriod({ from, to }: Period): Period {
  const end = addDays(from, -1);
  if (from === monthStart(from) && to === monthEnd(from)) return { from: monthStart(end), to: end };
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
  return { from: addDays(end, -days), to: end };
}

export function createManagerReports(ctx: Ctx) {
  const inPeriod = (iso: string, p: Period) => dayOf(iso) >= p.from && dayOf(iso) <= p.to;
  const visitIndex = () => new Map(ctx.data().appointments.map((a) => [a.id, a]));
  const doctorName = (id: string | undefined) => ctx.employees().find((e) => e.id === id)?.shortName ?? '—';
  const patientName = (p: Patient | undefined) => (p ? [p.lastName, p.firstName, p.middleName].filter(Boolean).join(' ') : '—');
  /** Часть ФИО, телефона или номера карты. */
  const matcher = (text = '') => {
    const words = text.toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter(Boolean);
    const digits = text.replace(/\D/g, '');
    if (words.length === 0) return () => true;
    return (p: Patient | undefined) => {
      const name = patientName(p).toLowerCase().replace(/ё/g, 'е');
      return words.every((w) => name.includes(w)) || (digits.length >= 3 && !/[a-zа-я]/i.test(text) && Boolean(p && (p.phone.replace(/\D/g, '').includes(digits) || p.cardNo.includes(digits))));
    };
  };
  const patientIndex = () => new Map(ctx.data().patients.map((p) => [p.id, p]));

  const discountIndex = () => {
    const m = new Map<string, number>();
    for (const d of ctx.discounts()) m.set(d.renderedServiceId, (m.get(d.renderedServiceId) ?? 0) + d.amountKop);
    return m;
  };
  /**
   * Прайс − скидки − возвраты = выручка. В начислении скидка и возврат лежат одной суммой (discountKop),
   * поэтому скидку берём из журнала скидок, а остаток считаем возвратом: иначе возврат попал бы в отчёт по скидкам.
   */
  const moneyOf = (list: RenderedService[], discounts: Map<string, number>) => {
    const gross = sum(list, (r) => r.priceKop * r.qty);
    const discount = sum(list, (r) => discounts.get(r.id) ?? 0);
    const total = sum(list, amountOf);
    const paid = sum(list, (r) => r.paidKop);
    return { gross, discount, refund: gross - discount - total, total, paid, due: total - paid };
  };
  const renderedIn = (p: Period, doctorId?: string) => {
    const visits = visitIndex();
    return ctx.data().rendered.filter((r) => inPeriod(r.renderedAt, p) && (!doctorId || visits.get(r.appointmentId)?.doctorId === doctorId));
  };
  const cameIn = (p: Period, doctorId?: string) => ctx.data().appointments.filter((a) => a.status === 'completed' && inPeriod(a.start, p) && (!doctorId || a.doctorId === doctorId));
  const visitsOf = (list: RenderedService[]) => new Set(list.map((r) => r.appointmentId)).size;
  /** Правило то же, что в «Выручке»: бесплатный визит средний чек не занижает. */
  const averageVisit = (list: RenderedService[]) => {
    const n = visitsOf(list.filter((r) => amountOf(r) > 0));
    return n > 0 ? Math.round(sum(list, amountOf) / n / 100) * 100 : null;
  };
  const hasData = (p: Period) => ctx.data().rendered.some((r) => dayOf(r.renderedAt) <= p.from);

  // ---------------------------------------------------------------- финансовый отчёт

  /** Форма клиники (29.12). Деньги, а не начисления: «Выручка от медицинских услуг» здесь — всё, что заплатили пациенты, вместе с авансами. */
  function finance(query: ReportQuery): Body & { period?: string } {
    const fin = ctx.finance();
    // Раньше начала учёта в системе нет ни расходов, ни остатков. Берём только дни, за которые есть всё: иначе рентабельность была бы выдуманной.
    const early = query.from < fin.startDate;
    const tracked = query.to >= fin.startDate;
    const q = { ...query, from: early && tracked ? fin.startDate : query.from };
    const live = fin.operations.filter((o) => !o.cancelled);
    const ops = live.filter((o) => o.date >= q.from && o.date <= q.to);
    const money = sum(ops.filter((o) => o.auto), (o) => o.amountKop);
    const services = sum(renderedIn(q), amountOf);
    const costs = ops.filter(isCost);
    const expense = tracked ? sum(costs, (o) => o.amountKop) : null;
    const invested = sum(ops.filter((o) => o.category === INVESTMENT_CATEGORY), (o) => o.amountKop);
    const margin = (base: number) => (expense === null || base <= 0 ? null : (base - expense) / base);
    const { sections, broken } = q.view === 'full' ? fullFinance(q, fin, live, ops, money) : { sections: briefFinance(), broken: false };

    function briefFinance(): ReportSection[] {
      const of = (categories: string[]) => (tracked ? sum(costs.filter((o) => categories.includes(o.category ?? 'Прочее')), (o) => o.amountKop) : null);
      const line = (no: string, name: string, n: number | null): Cell[] => [no, name, n, n === null ? null : share(n, money), n === null ? null : share(n, services)];
      const result = (no: string, name: string, base: number, spent: number | null): Cell[] => [no, name, base, spent, spent === null ? null : base - spent, spent === null || base <= 0 ? null : (base - spent) / base];
      return [
        { title: '1. Выручка', columns: [col('№', 'text'), col('Показатель', 'text'), col('Сумма', 'money')], rows: [['1.1', 'Выручка от медицинских услуг', money], ['1.2', 'Сумма оказанных услуг', services]], ordered: true },
        {
          title: '2. Расходы',
          columns: [col('№', 'text'), col('Статья', 'text'), col('Итого', 'money'), col('%', 'percent'), col('% (усл)', 'percent')],
          rows: BRIEF_ROWS.map(([name, categories], i) => line(`2.${i + 1}`, name, of(categories))),
          total: line('', 'Итого расходы', expense),
          ordered: true,
        },
        {
          title: '3. Остаток по операционной деятельности',
          columns: [col('№', 'text'), col('Считаем от', 'text'), col('Сумма', 'money'), col('Расходы', 'money'), col('Остаток', 'money'), col('Рентабельность', 'percent')],
          rows: [result('3.1', 'Выручки от медицинских услуг', money, expense), result('3.2', 'Суммы оказанных услуг', services, expense)],
          ordered: true,
        },
      ];
    }

    return {
      title: q.view === 'full' ? 'Финансовый отчёт, полный' : 'Финансовый отчёт, краткий',
      ...(tracked && { period: `${formatDate(q.from)} – ${formatDate(q.to)}` }),
      kpis: [
        { label: 'Выручка от медицинских услуг', value: money, kind: 'money', tone: 'ok' },
        { label: 'Сумма оказанных услуг', value: services, kind: 'money' },
        { label: 'Расходы клиники', value: expense, kind: 'money' },
        { label: 'Рентабельность', value: margin(money), kind: 'percent', tone: expense === null ? undefined : expense > money ? 'warn' : 'ok' },
        ...(invested > 0 ? [{ label: 'Инвестиционные расходы', value: invested, kind: 'money' as const }] : []),
      ],
      warning: broken
        ? 'Остатки не сходятся: начало периода плюс доходы минус расходы и инвестиции не равно концу периода. Отчёту нельзя верить, пока причина не найдена.'
        : !early
          ? undefined
          : `Учёт денег ведётся с ${formatDate(fin.startDate)}. ${tracked ? 'Отчёт построен с этого дня.' : 'За выбранный период в нём нет ни поступлений, ни расходов.'}`,
      sections,
      notes: [
        'Выручка от медицинских услуг — деньги, которые заплатили пациенты за период, вместе с авансами и за вычетом возвратов.',
        'Сумма оказанных услуг — услуги, оказанные за период, после скидок. Та же цифра, что выручка в отчёте «Оказанные / оплаченные».',
        '% — доля от выручки от медицинских услуг, % (усл) — от суммы оказанных услуг.',
        'ЗТЛ — статья «Лаборатория», эквайринг — «Комиссия банка», холдинг — платежи управляющей компании.',
        'Инвестиционные расходы в расходы клиники и рентабельность не входят: крупная покупка сделала бы один месяц убыточным, а остальные слишком прибыльными.',
        'Расходы клиники — все внесённые расходы. Перемещения между своими счетами, займы, взносы, инвестиции и выплаты собственнику в них не входят: это не затраты на работу клиники.',
        'Рентабельность считается по оплаченным расходам. Начисленная, но не выплаченная зарплата и неоплаченные счета её пока не снижают.',
        ...(q.view === 'full' ? ['«Счёт» — расчётный счёт вместе с оплатами по картам и СБП, которые банк ещё не зачислил.', 'Начало периода плюс доходы минус расходы и инвестиции равно концу периода по каждой кассе и по счёту. Система проверяет это сама.'] : []),
      ],
    };
  }

  type Line = { name: string; group: boolean; values: number[]; percent: number | null };

  function fullFinance(q: ReportQuery, fin: FinanceData, live: FinOperation[], ops: FinOperation[], money: number): { sections: ReportSection[]; broken: boolean } {
    // Каждая касса — свой столбец, всё безналичное — один столбец «Счёт».
    const cash = fin.accounts.filter((a) => a.kind === 'till' || a.kind === 'cash');
    const places = [...cash.map((a) => ({ name: a.name, ids: [a.id] })), { name: 'Счёт', ids: fin.accounts.filter((a) => !cash.includes(a)).map((a) => a.id) }];
    const placeOf = (id: string) => places.findIndex((p) => p.ids.includes(id));
    const spread = <T>(list: T[], at: (x: T) => string, amount: (x: T) => number) => places.map((_, i) => sum(list.filter((x) => placeOf(at(x)) === i), amount));
    const all = (xs: number[]) => sum(xs, (n) => n);
    const kop = (o: FinOperation) => o.amountKop;
    const isEmpty = (l: Line) => l.values.every((n) => n === 0);

    /** Группа и её строки: кому или от кого. Одинокая строка без имени повторяла бы группу. */
    const grouped = (list: FinOperation[], order: string[], percent: (n: number) => number | null): Line[] =>
      order.flatMap((category) => {
        const own = list.filter((o) => o.category === category);
        if (own.length === 0) return [];
        const line = (name: string, group: boolean, xs: FinOperation[]): Line => {
          const values = spread(xs, (o) => o.accountId, kop);
          return { name, group, values, percent: percent(all(values)) };
        };
        const names = [...groupBy(own, (o) => o.counterparty ?? 'Без уточнения')];
        return [line(category, true, own), ...(own.some((o) => o.counterparty) ? names.map(([k, xs]) => line(k, false, xs)).sort((a, b) => all(b.values) - all(a.values)) : [])];
      });

    const isCash = (id: string | undefined) => cash.some((a) => a.id === id);
    const moves = ops.filter((o) => o.kind === 'transfer' && placeOf(o.accountId) !== placeOf(o.toAccountId!));
    const moveName = (o: FinOperation) => (isCash(o.accountId) ? (isCash(o.toAccountId) ? 'Между кассами' : 'Сдача наличных в банк') : 'Получение наличных в банке');
    const moveLines = (at: (o: FinOperation) => string): Line[] =>
      moves.length === 0 ? [] : [{ name: 'Перемещения между своими счетами', group: true, values: spread(moves, at, kop), percent: null }, ...[...groupBy(moves, moveName)].map(([name, xs]): Line => ({ name, group: false, values: spread(xs, at, kop), percent: null }))];

    const patients = ops.filter((o) => o.auto);
    const none = () => null;
    const income: Line[] = [
      { name: 'Выручка от медицинских услуг', group: true, values: spread(patients, (o) => o.accountId, (o) => o.amountKop - (o.advanceKop ?? 0)), percent: null },
      { name: 'Взнос на лицевой счёт (авансы)', group: true, values: spread(patients, (o) => o.accountId, (o) => o.advanceKop ?? 0), percent: null },
      ...grouped(ops.filter((o) => o.kind === 'income' && !o.auto), INCOME_CATEGORIES, none),
      ...moveLines((o) => o.toAccountId!),
    ];
    const spent = ops.filter((o) => o.kind === 'expense');
    const costs = spent.filter(isCost);
    const invest = grouped(spent, [INVESTMENT_CATEGORY], none);
    const expense: Line[] = [
      ...grouped(costs, EXPENSE_CATEGORIES, (n) => share(n, money)),
      ...grouped(spent, [OWNER_PAYOUT], none),
      ...moveLines((o) => o.accountId),
    ];
    const totals = (list: Line[]) => places.map((_, i) => sum(list.filter((l) => l.group), (l) => l.values[i]));
    const cut = (xs: number[]): Cell[] => [...xs, all(xs)];
    const balance = (until: (o: FinOperation) => boolean) => places.map((p) => sum(p.ids, (id) => sum(live.filter(until), (o) => effectOn(o, id))));
    const start = balance((o) => o.date < q.from);
    const end = balance((o) => o.date <= q.to);
    const [incomeTotal, expenseTotal, investTotal] = [totals(income), totals(expense), totals(invest)];

    const columns = [col('№', 'text'), col('Статья', 'text'), ...places.map((p) => col(p.name, 'money')), col('Итого', 'money')];
    /** «Наличные» и «Безналичные» под каждой таблицей, как в форме клиники. Прочерк — у кассы не бывает безналичных, у счёта наличных. */
    const kinds = (xs: number[]): Cell[][] => [
      ['', 'Наличные', ...xs.slice(0, -1), null, all(xs.slice(0, -1))],
      ['', 'Безналичные', ...xs.slice(0, -1).map(() => null), xs.at(-1)!, xs.at(-1)!],
    ];
    const number = (section: number, list: Line[]) => {
      let [group, item] = [0, 0];
      return list.map((l) => (l.group ? ((item = 0), `${section}.${++group}`) : `${section}.${group}.${++item}`));
    };
    const flow = (section: number, title: string, list: Line[], total: number[], extra: { rows: Cell[][]; percent?: Cell }): ReportSection => {
      const shown = list.filter((l) => !isEmpty(l));
      const no = number(section, shown);
      const tail = (row: Cell[], p: Cell = ''): Cell[] => (extra.percent === undefined ? row : [...row, p]);
      return {
        title: `${section}. ${title}`,
        columns: extra.percent === undefined ? columns : [...columns, col('%', 'percent')],
        rows: [...shown.map((l, i) => tail([no[i], l.name, ...cut(l.values)], l.percent)), ...extra.rows, ...kinds(total).map((x) => tail(x))],
        strong: [...shown.map((l) => l.group), ...extra.rows.map(() => true), false, false],
        total: tail(['', 'Итого по кассам и счёту', ...cut(total)]),
        ordered: true,
      };
    };
    const rest = (section: number, title: string, xs: number[]): ReportSection => ({ title: `${section}. ${title}`, columns, rows: kinds(xs), total: ['', 'Итого по кассам и счёту', ...cut(xs)], ordered: true });
    const costTotals = spread(costs, (o) => o.accountId, kop);
    return {
      broken: places.some((_, i) => start[i] + incomeTotal[i] - expenseTotal[i] - investTotal[i] !== end[i]),
      sections: [
        rest(1, 'Остаток на начало периода', start),
        flow(2, 'Доходы', income, incomeTotal, { rows: [['', 'Из них от пациентов', ...cut(spread(patients, (o) => o.accountId, kop))]] }),
        flow(3, 'Расходы', expense, expenseTotal, { rows: [['', 'Из них расходы клиники', ...cut(costTotals), share(all(costTotals), money)]], percent: '' }),
        flow(4, 'Прочее (инвестиционные расходы)', invest, investTotal, { rows: [] }),
        rest(5, 'Остаток на конец периода', end),
      ],
    };
  }

  // ---------------------------------------------------------------- оказанные услуги

  function services(q: ReportQuery): Body {
    const discounts = discountIndex();
    const visits = visitIndex();
    const patients = patientIndex();
    const catalog = new Map(ctx.services().map((s) => [s.id, s]));
    const wanted = matcher(q.patient);
    const list = renderedIn(q, q.doctorId).filter((r) => (!q.serviceId || r.serviceId === q.serviceId) && wanted(patients.get(r.patientId)));
    const all = moneyOf(list, discounts);
    const qty = sum(list, (r) => r.qty);
    const category = (r: RenderedService) => catalog.get(r.serviceId)?.category ?? 'Без раздела';
    const row = (cells: Cell[], rs: RenderedService[]): Cell[] => {
      const m = moneyOf(rs, discounts);
      const n = sum(rs, (r) => r.qty);
      return [...cells, n, visitsOf(rs), m.gross, m.discount, m.refund, m.total, share(m.total, all.total)];
    };
    const columns = [col('Количество', 'int'), col('Визитов', 'int'), col('По прейскуранту', 'money'), col('Скидки', 'money'), col('Возвраты', 'money'), col('Выручка', 'money', true), col('Доля', 'percent')];
    const summary: ReportSection[] = [
      { title: 'По услугам', columns: [col('Услуга', 'text'), col('Раздел', 'text'), ...columns], rows: [...groupBy(list, (r) => r.name)].map(([k, rs]) => row([k, category(rs[0])], rs)).sort(desc(7)), total: row(['Итого', ''], list), empty: 'За этот период услуг не оказано.' },
      { title: 'По разделам прейскуранта', columns: [col('Раздел', 'text'), ...columns], rows: [...groupBy(list, category)].map(([k, rs]) => row([k], rs)).sort(desc(6)), total: row(['Итого'], list), empty: 'За этот период услуг не оказано.' },
    ];
    const register: ReportSection = {
      title: 'Каждая услуга',
      columns: [col('Дата', 'date'), col('Пациент', 'text'), col('Врач', 'text'), col('Услуга', 'text'), col('Зуб', 'text'), col('Количество', 'int'), col('По прейскуранту', 'money'), col('Скидка', 'money'), col('Возврат', 'money'), col('К оплате', 'money'), col('Оплачено', 'money')],
      rows: [...list]
        .sort((a, b) => b.renderedAt.localeCompare(a.renderedAt))
        .map((r): Cell[] => {
          const m = moneyOf([r], discounts);
          return [dayOf(r.renderedAt), patientName(patients.get(r.patientId)), doctorName(visits.get(r.appointmentId)?.doctorId), r.name, r.tooth ?? '', r.qty, m.gross, m.discount, m.refund, m.total, m.paid];
        }),
      total: ['Итого', '', '', '', '', qty, all.gross, all.discount, all.refund, all.total, all.paid],
      empty: 'За этот период услуг не оказано.',
    };
    return {
      title: 'Оказанные услуги',
      kpis: [
        { label: 'Оказано услуг', value: qty, kind: 'int', tone: 'ok' },
        { label: 'Выручка', value: all.total, kind: 'money', tone: 'ok' },
        { label: 'Средняя цена услуги', value: qty > 0 ? Math.round(all.total / qty / 100) * 100 : null, kind: 'money' },
        { label: 'Услуг на визит', value: visitsOf(list) > 0 ? (qty / visitsOf(list)).toFixed(1).replace('.', ',') : null, kind: 'text' },
      ],
      sections: q.view === 'list' ? [register] : summary,
      notes: ['Услуга попадает в отчёт, когда врач закрыл приём, по дате оказания. Оплачена она или нет, значения не имеет.', 'По прейскуранту минус скидки минус возвраты = выручка. Без фильтров итог равен отчёту «Оказанные / оплаченные» за тот же период.', 'Средняя цена услуги считается вместе с бесплатными консультациями.'],
    };
  }

  // ---------------------------------------------------------------- скидки

  function discountsReport(q: ReportQuery): Body {
    const visits = visitIndex();
    const patients = patientIndex();
    const list = renderedIn(q, q.doctorId);
    const byId = new Map(list.map((r) => [r.id, r]));
    const entries = ctx.discounts().flatMap((d) => {
      const r = byId.get(d.renderedServiceId);
      return r && d.amountKop > 0 ? [{ d, r, doctorId: visits.get(r.appointmentId)?.doctorId ?? '' }] : [];
    });
    type Entry = (typeof entries)[number];
    const total = sum(entries, (x) => x.d.amountKop);
    const priceOf = (xs: Entry[]) => sum([...new Set(xs.map((x) => x.r))], (r) => r.priceKop * r.qty);
    const visitCount = (xs: Entry[]) => new Set(xs.map((x) => x.r.appointmentId)).size;
    const gross = sum(list, (r) => r.priceKop * r.qty);
    const grossBy = groupBy(list, (r) => visits.get(r.appointmentId)?.doctorId ?? '');
    const oneOff = entries.filter((x) => x.d.approvedBy);
    const group = (title: string, first: string, key: (x: Entry) => string): ReportSection => ({
      title,
      columns: [col(first, 'text'), col('Визитов', 'int'), col('Цена услуг', 'money'), col('Скидка', 'money', true), col('Средняя скидка', 'percent'), col('Доля от всех скидок', 'percent')],
      rows: [...groupBy(entries, key)].map(([k, xs]): Cell[] => [k, visitCount(xs), priceOf(xs), sum(xs, (x) => x.d.amountKop), share(sum(xs, (x) => x.d.amountKop), priceOf(xs)), share(sum(xs, (x) => x.d.amountKop), total)]).sort(desc(3)),
      total: ['Итого', visitCount(entries), priceOf(entries), total, share(total, priceOf(entries)), total > 0 ? 1 : null],
      empty: 'Скидок за этот период не было.',
    });
    return {
      title: 'Скидки',
      kpis: [
        { label: 'Скидок на сумму', value: total, kind: 'money', tone: total > 0 ? 'warn' : 'ok' },
        { label: 'От суммы по прейскуранту', value: share(total, gross), kind: 'percent' },
        { label: 'Визитов со скидкой', value: visitCount(entries), kind: 'int' },
        { label: 'Из них с разовой скидкой', value: visitCount(oneOff), kind: 'int' },
      ],
      sections: [
        group('По видам скидок', 'Вид скидки', (x) => x.d.name),
        {
          title: 'По врачам',
          columns: [col('Врач', 'text'), col('Визитов со скидкой', 'int'), col('Все услуги врача по прейскуранту', 'money'), col('Скидка', 'money', true), col('Доля скидок в его услугах', 'percent')],
          rows: [...groupBy(entries, (x) => x.doctorId)].map(([k, xs]): Cell[] => {
            const own = sum(grossBy.get(k) ?? [], (r) => r.priceKop * r.qty);
            return [doctorName(k), visitCount(xs), own, sum(xs, (x) => x.d.amountKop), share(sum(xs, (x) => x.d.amountKop), own)];
          }).sort(desc(3)),
          empty: 'Скидок за этот период не было.',
        },
        {
          title: 'Каждая скидка',
          columns: [col('Дата', 'date'), col('Пациент', 'text'), col('Врач', 'text'), col('Услуга', 'text'), col('Цена', 'money'), col('Скидка', 'money'), col('Процент', 'percent'), col('Основание', 'text'), col('Кто провёл', 'text'), col('Кто согласовал', 'text')],
          rows: [...entries]
            .sort((a, b) => b.r.renderedAt.localeCompare(a.r.renderedAt))
            .map(({ d, r, doctorId }): Cell[] => [dayOf(r.renderedAt), patientName(patients.get(r.patientId)), doctorName(doctorId), r.name, r.priceKop * r.qty, d.amountKop, share(d.amountKop, r.priceKop * r.qty), d.reason ? `${d.name}: ${d.reason}` : d.name, d.by, d.approvedBy ?? '']),
          total: ['Итого', '', '', '', priceOf(entries), total, share(total, priceOf(entries)), '', '', ''],
          empty: 'Скидок за этот период не было.',
        },
      ],
      notes: ['Скидка стоит в дне, когда оказана услуга, поэтому сумма равна столбцу «Скидки» в «Оказанных услугах».', 'Возвраты сюда не входят: деньги за услугу вернули, но скидкой это не было.', 'Типовую скидку даёт касса по списку управляющей. Разовую просит касса, согласует управляющая.'],
    };
  }

  // ---------------------------------------------------------------- пациенты, посетившие клинику

  function patients(q: ReportQuery): Body {
    const index = patientIndex();
    const visits = visitIndex();
    const cameAll = cameIn(q, q.doctorId);
    const firstIds = new Set(cameAll.filter((a) => a.firstVisit).map((a) => a.patientId));
    const inType = (patientId: string) => !q.visitType || firstIds.has(patientId) === (q.visitType === 'first');
    const came = cameAll.filter((a) => inType(a.patientId));
    const money = groupBy(renderedIn(q, q.doctorId), (r) => r.patientId);
    const next = new Map<string, string>();
    for (const a of ctx.data().appointments) {
      if (a.start <= DEMO_NOW || (a.status !== 'booked' && a.status !== 'confirmed')) continue;
      const known = next.get(a.patientId);
      if (!known || a.start < known) next.set(a.patientId, a.start);
    }
    const byPatient = [...groupBy(came, (a) => a.patientId)].map(([id, list]) => ({ p: index.get(id)!, list, first: firstIds.has(id), next: next.get(id), total: sum(money.get(id) ?? [], amountOf) }));
    const noNext = byPatient.filter((x) => !x.next);
    const shown = (q.view === 'no-next' ? noNext : byPatient).sort((a, b) => b.total - a.total || patientName(a.p).localeCompare(patientName(b.p)));
    const firstCount = byPatient.filter((x) => x.first).length;
    const doctorsOf = (list: Appointment[]) => [...new Set(list.map((a) => doctorName(a.doctorId)))].join(', ');
    const total = sum(byPatient, (x) => x.total);
    const byDoctor = groupBy(came, (a) => a.doctorId);
    const revenueByDoctor = groupBy(renderedIn(q, q.doctorId).filter((r) => inType(r.patientId)), (r) => visits.get(r.appointmentId)?.doctorId ?? '');
    const unique = (list: Appointment[]) => new Set(list.map((a) => a.patientId)).size;
    return {
      title: 'Пациенты, посетившие клинику',
      kpis: [
        { label: 'Пациентов', value: byPatient.length, kind: 'int', tone: 'ok' },
        { label: 'Первичных', value: firstCount, kind: 'int' },
        { label: 'Повторных', value: byPatient.length - firstCount, kind: 'int' },
        { label: 'Визитов', value: came.length, kind: 'int' },
        { label: 'Без следующей записи', value: share(noNext.length, byPatient.length), kind: 'percent', tone: noNext.length > 0 ? 'warn' : 'ok' },
      ],
      sections: [
        {
          title: 'По врачам',
          columns: [col('Врач', 'text'), col('Пациентов', 'int', true), col('Первичных', 'int'), col('Визитов', 'int'), col('Выручка', 'money')],
          rows: [...byDoctor].map(([k, list]): Cell[] => [doctorName(k), unique(list), unique(list.filter((a) => a.firstVisit)), list.length, sum(revenueByDoctor.get(k) ?? [], amountOf)]).sort(desc(1)),
          total: ['Итого', byPatient.length, firstCount, came.length, total],
          empty: 'За этот период визитов не было.',
        },
        {
          title: q.view === 'no-next' ? 'Пациенты без следующей записи' : 'Все пациенты',
          columns: [col('Пациент', 'text'), col('Телефон', 'text'), col('Карта', 'text'), col('Тип', 'text'), col('Визитов', 'int'), col('Последний визит', 'date'), col('Врачи', 'text'), col('Источник', 'text'), col('Выручка', 'money'), col('Долг', 'money'), col('Следующая запись', 'date')],
          rows: shown.map(({ p, list, first, next: at, total: n }): Cell[] => [patientName(p), p.phone, p.cardNo, first ? 'Первичный' : 'Повторный', list.length, dayOf(list.map((a) => a.start).sort().at(-1)!), doctorsOf(list), p.source, n, ctx.debtOf(p.id), at ? dayOf(at) : null]),
          total: [`Итого: ${shown.length}`, '', '', '', sum(shown, (x) => x.list.length), '', '', '', sum(shown, (x) => x.total), sum(shown, (x) => ctx.debtOf(x.p.id)), ''],
          empty: q.view === 'no-next' ? 'Все пациенты записаны на следующий визит.' : 'За этот период визитов не было.',
        },
      ],
      notes: ['Посетил клинику — визит состоялся и врач закрыл приём. Неявки, отмены и пациенты, которые сейчас в кресле, сюда не входят.', 'Первичный — первый в жизни визит в клинику состоялся в этом периоде.', 'Пациент, который был у двух врачей, посчитан у каждого, а в итоге один раз.', 'Долг — весь долг пациента на сегодня, а не только за этот период.', 'Без следующей записи — не всегда потеря: лечение могло закончиться. Но это список, с которого стоит начинать обзвон.'],
    };
  }

  // ---------------------------------------------------------------- рейтинг врачей

  /** Выработка, часы и средние — из «Показателей врачей»: рейтинг, отчёт и зарплата показывают одну цифру. */
  function ranked(p: Period, by: 'total' | 'perHour') {
    const kpi = ctx.kpi(p.from, p.to);
    return ctx
      .employees()
      .map((e) => {
        const k = kpi.of(e.id);
        return { e, minutes: k.workMin, total: k.amountKop, visits: k.visits.length, average: k.values.check, perHour: k.values.hour };
      })
      .filter((x) => x.minutes > 0 || x.total > 0)
      .sort((a, b) => (b[by] ?? -1) - (a[by] ?? -1));
  }

  /**
   * Сегодня не входит ни в выработку, ни в часы: смена не закончилась и занизила бы сумму в час.
   * Правило то же, что в «Показателях врачей»: иначе две цифры с одним названием разойдутся.
   */
  function rating(query: ReportQuery): Body & { period?: string } {
    const yesterday = addDays(DEMO_TODAY, -1);
    const q = { ...query, to: query.to > yesterday ? yesterday : query.to };
    const by = q.view === 'hour' ? 'perHour' : 'total';
    const everyone = ranked(q, by);
    const list = everyone.filter((x) => !q.doctorId || x.e.id === q.doctorId);
    const clinic = sum(everyone, (x) => x.total);
    const prev = previousPeriod(query);
    const before = hasData(prev) ? ranked(prev, by) : [];
    const total = sum(list, (x) => x.total);
    const minutes = sum(list, (x) => x.minutes);
    const perHour = minutes > 0 ? Math.round((total * 60) / minutes / 100) * 100 : null;
    const place = (id: string) => before.findIndex((x) => x.e.id === id) + 1 || null;
    const placeNow = (id: string) => everyone.findIndex((x) => x.e.id === id) + 1;
    const all = renderedIn(q, q.doctorId);
    return {
      title: 'Рейтинг врачей по выработке',
      // Показываем дни, которые посчитаны на самом деле, а не выбранные.
      ...(q.from <= q.to && { period: `${formatDate(q.from)} – ${formatDate(q.to)}` }),
      kpis: [
        { label: q.doctorId ? 'Выработка врача' : 'Выработка всех врачей', value: total, kind: 'money', tone: 'ok' },
        { label: 'Выработка в час', value: perHour, kind: 'money' },
        { label: 'Средний чек визита', value: averageVisit(all), kind: 'money' },
        q.doctorId
          ? { label: `Место из ${everyone.length}`, value: list[0] ? placeNow(q.doctorId) : null, kind: 'int' }
          : { label: by === 'total' ? 'Первое место' : 'Первое место в час', value: list[0]?.e.shortName ?? null, kind: 'text' },
      ],
      sections: [
        {
          title: by === 'total' ? 'По сумме выработки' : 'По выработке в час',
          columns: [col('Место', 'int'), col('Врач', 'text'), col('Специальность', 'text'), col('Выработка', 'money', by === 'total'), col('Доля', 'percent'), col('Отработано', 'minutes'), col('Выработка в час', 'money', by === 'perHour'), col('Визитов', 'int'), col('Средний чек', 'money'), col('Место в прошлом периоде', 'int')],
          rows: list.map((x): Cell[] => [placeNow(x.e.id), x.e.shortName, x.e.specialty, x.total, share(x.total, clinic), x.minutes, x.perHour, x.visits, x.average, place(x.e.id)]),
          total: ['', 'Итого', '', total, share(total, clinic), minutes, perHour, visitsOf(all), averageVisit(all), ''],
          empty: 'Законченных смен в этом периоде нет.',
        },
      ],
      notes: [
        'Выработка — оказанные услуги после скидок и возвратов, по дате оказания. Та же цифра, что в отчёте «Оказанные / оплаченные» за эти дни.',
        'Выработка в час — выработка, делённая на время смен по расписанию вместе с пустыми окнами.',
        'Сегодняшний день не учтён: смены ещё идут. Он появится в рейтинге завтра.',
        'Сумма зависит от числа смен и специальности: ортопед с коронками всегда будет выше терапевта. Работу врачей честнее сравнивать в час и внутри одной специальности.',
        `Прошлый период: ${formatDate(prev.from)} – ${formatDate(prev.to)}.`,
      ],
    };
  }

  return { finance, services, discounts: discountsReport, patients, rating };
}
