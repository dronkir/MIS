/**
 * Отчёты управляющей (ОТЧ-08…12): финансовый, оказанные услуги, скидки, посетившие пациенты, рейтинг врачей.
 * Выручка, деньги и средний чек считаются так же, как в reportsMock: одна цифра не может отличаться в двух отчётах.
 */
import { amountOf } from '../../domain/appointment';
import { effectOn, type FinAccount, type FinOperation } from '../../domain/finance';
import type { Cell, Report, ReportColumn, ReportSection } from '../../domain/reports';
import { addDays, clinicParts, durationMin, formatDate, monthEnd, monthStart } from '../../domain/time';
import type { Appointment, Employee, Patient, PaymentMethod, RenderedService, Service, Shift } from '../../domain/types';
import type { ReportQuery } from '../contract';
import type { DiscountEntry, MockReceipt } from './billingMock';
import { DEMO_NOW, DEMO_TODAY } from './fixtures';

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
  suppliersDueKop: number;
}

interface Ctx {
  employees: () => Employee[];
  services: () => Service[];
  shifts: () => Shift[];
  data: () => { patients: Patient[]; appointments: Appointment[]; rendered: RenderedService[]; receipts: MockReceipt[] };
  debtOf: (patientId: string) => number;
  discounts: () => DiscountEntry[];
  finance: () => FinanceData;
  directionOf: (serviceId: string) => string;
}

const OWNER_PAYOUT = 'Выплата собственнику';
const METHODS: [PaymentMethod, string][] = [['cash', 'Наличные'], ['card', 'Карта'], ['sbp', 'СБП']];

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
const change = (now: number | null, was: number | null) => (now === null || was === null || was <= 0 ? null : (now - was) / was);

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

  const received = (list: MockReceipt[], method?: PaymentMethod) => sum(list, (r) => (r.refund ? -1 : 1) * sum(r.tenders.filter((t) => !method || t.method === method), (t) => t.amountKop));
  const receiptsIn = (p: Period) => ctx.data().receipts.filter((r) => inPeriod(r.createdAt, p));
  /** Чек целиком относится к одному назначению: разные признаки расчёта касса пробивает разными чеками. */
  const purposeOf = (r: MockReceipt) => {
    if (r.refund) return 'Возвраты пациентам';
    if (r.lines.some((l) => l.attribute === 'Оплата кредита')) return 'Погашение старых долгов';
    if (r.lines.some((l) => l.attribute === 'Аванс' || l.attribute.startsWith('Предоплата'))) return 'Авансы за будущее лечение';
    return 'Оплата оказанных услуг';
  };

  function financeTotals(p: Period) {
    const fin = ctx.finance();
    const list = renderedIn(p);
    const m = moneyOf(list, discountIndex());
    const visits = cameIn(p);
    const ops = fin.operations.filter((o) => !o.cancelled && o.date >= p.from && o.date <= p.to);
    const money = received(receiptsIn(p));
    // До начала учёта расходов нет в системе: ноль вместо них показал бы несуществующую прибыль.
    const expense = p.from < fin.startDate ? null : sum(ops.filter((o) => o.kind === 'expense' && o.category !== OWNER_PAYOUT), (o) => o.amountKop);
    return { ...m, list, ops, money, expense, result: expense === null ? null : money - expense, average: averageVisit(list), visits: visits.length, patients: new Set(visits.map((a) => a.patientId)).size, first: new Set(visits.filter((a) => a.firstVisit).map((a) => a.patientId)).size };
  }

  function finance(q: ReportQuery): Body {
    const fin = ctx.finance();
    const now = financeTotals(q);
    const prev = previousPeriod(q);
    const was = hasData(prev) ? financeTotals(prev) : null;
    const line = (label: string, get: (t: ReturnType<typeof financeTotals>) => number | null): Cell[] => {
      const [a, b] = [get(now), was && get(was)];
      return [label, a, b, change(a, b)];
    };
    const compare = (first: string, kind: 'money' | 'int') => [col(first, 'text'), col('За период', kind), col('Прошлый период', kind), col('Изменение', 'percent')];
    const brief: ReportSection[] = [
      {
        title: 'Главные цифры',
        columns: compare('Показатель', 'money'),
        rows: [
          line('Оказано услуг по прейскуранту', (t) => t.gross),
          line('Скидки', (t) => t.discount),
          line('Возвраты за услуги', (t) => t.refund),
          line('Выручка', (t) => t.total),
          line('Из неё не оплачено', (t) => t.due),
          line('Получено денег от пациентов', (t) => t.money),
          line('Расходы клиники', (t) => t.expense),
          line('Денежный результат', (t) => t.result),
          line('Средний чек визита', (t) => t.average),
        ],
      },
      { title: 'Пациенты', columns: compare('Показатель', 'int'), rows: [line('Состоялось визитов', (t) => t.visits), line('Пациентов', (t) => t.patients), line('Из них новых', (t) => t.first)] },
    ];
    return {
      title: 'Финансовый отчёт',
      kpis: [
        { label: 'Выручка', value: now.total, kind: 'money', tone: 'ok' },
        { label: 'Получено денег', value: now.money, kind: 'money' },
        { label: 'Расходы клиники', value: now.expense, kind: 'money' },
        { label: 'Денежный результат', value: now.result, kind: 'money', tone: now.result === null ? undefined : now.result < 0 ? 'warn' : 'ok' },
      ],
      warning: q.from < fin.startDate ? `Расходы ведутся в системе с ${formatDate(fin.startDate)}. За более ранние дни их нет, поэтому расходы и результат не посчитаны.` : undefined,
      sections: q.view === 'full' ? [...brief, ...fullSections(q, now, fin)] : brief,
      notes: [
        `Прошлый период: ${formatDate(prev.from)} – ${formatDate(prev.to)}. Полный месяц сравнивается с прошлым месяцем, другой период — с таким же числом дней перед ним. Прочерк — сравнить не с чем.`,
        'Выручка — оказанные услуги после скидок и возвратов, по дате оказания. Получено денег — чеки за период минус возвраты.',
        'Денежный результат — полученные деньги минус внесённые расходы. Это не прибыль: начисленная, но не выплаченная зарплата, неоплаченные счета поставщиков и налоги появятся в нём только после оплаты.',
        'Взносы, займы и выплаты собственнику в результат не входят: это не заработок и не расход клиники.',
      ],
    };
  }

  function fullSections(q: ReportQuery, now: ReturnType<typeof financeTotals>, fin: FinanceData): ReportSection[] {
    const discounts = discountIndex();
    const visits = visitIndex();
    const revenueBy = (title: string, first: string, key: (r: RenderedService) => string): ReportSection => ({
      title,
      columns: [col(first, 'text'), col('Визитов', 'int'), col('По прейскуранту', 'money'), col('Скидки', 'money'), col('Возвраты', 'money'), col('Выручка', 'money', true), col('Доля', 'percent'), col('Оплачено', 'money'), col('Не оплачено', 'money')],
      rows: [...groupBy(now.list, key)]
        .map(([k, rs]): Cell[] => {
          const m = moneyOf(rs, discounts);
          return [k, visitsOf(rs), m.gross, m.discount, m.refund, m.total, share(m.total, now.total), m.paid, m.due];
        })
        .sort(desc(5)),
      total: ['Итого', visitsOf(now.list), now.gross, now.discount, now.refund, now.total, now.total > 0 ? 1 : null, now.paid, now.due],
      empty: 'За этот период услуг не оказано.',
    });
    const receipts = receiptsIn(q).filter((r) => r.tenders.length > 0);
    const byMethods = (list: MockReceipt[]): Cell[] => [...METHODS.map(([m]) => received(list, m)), received(list)];
    const other = now.ops.filter((o) => !o.auto && o.kind !== 'transfer');
    const isFinancing = (o: FinOperation) => o.kind === 'income' || o.category === OWNER_PAYOUT;
    const byCategory = (list: FinOperation[]) => [...groupBy(list, (o) => o.category ?? 'Прочее')].map(([k, xs]): [string, FinOperation[], number] => [k, xs, sum(xs, (o) => o.amountKop)]).sort((a, b) => b[2] - a[2]);
    const expenses = other.filter((o) => !isFinancing(o));
    const untracked = `Расходы ведутся в системе с ${formatDate(fin.startDate)}.`;

    const live = fin.operations.filter((o) => !o.cancelled);
    const accounts = fin.accounts.map((a): Cell[] => {
      const effect = (list: FinOperation[]) => sum(list, (o) => effectOn(o, a.id));
      const own = live.filter((o) => o.date >= q.from && o.date <= q.to);
      const start = effect(live.filter((o) => o.date < q.from));
      const income = effect(own.filter((o) => o.kind === 'income'));
      const expense = 0 - effect(own.filter((o) => o.kind === 'expense'));
      const moved = effect(own.filter((o) => o.kind === 'transfer'));
      return [a.name, start, income, expense, moved, start + income - expense + moved];
    });

    const days: Cell[][] = [];
    for (let d = q.from; d <= q.to; d = addDays(d, 1)) {
      const day = { from: d, to: d };
      const t = { revenue: sum(renderedIn(day), amountOf), money: received(receiptsIn(day)) };
      const spent = d < fin.startDate ? null : sum(expenses.filter((o) => o.date === d), (o) => o.amountKop);
      if (t.revenue || t.money || spent) days.push([d, t.revenue, t.money, spent, spent === null ? null : t.money - spent]);
    }
    const debt = sum(ctx.data().patients, (p) => ctx.debtOf(p.id));
    return [
      revenueBy('Выручка по направлениям', 'Направление', (r) => ctx.directionOf(r.serviceId)),
      revenueBy('Выручка по врачам', 'Врач', (r) => doctorName(visits.get(r.appointmentId)?.doctorId)),
      {
        title: 'Деньги пациентов: за что и как заплатили',
        columns: [col('Назначение', 'text'), ...METHODS.map(([, label]) => col(label, 'money')), col('Всего', 'money', true)],
        rows: [...groupBy(receipts, purposeOf)].map(([k, rs]): Cell[] => [k, ...byMethods(rs)]).sort(desc(4)),
        total: ['Итого', ...byMethods(receipts)],
        empty: 'Оплат за этот период не было.',
      },
      {
        title: 'Расходы клиники по статьям',
        columns: [col('Статья', 'text'), col('Операций', 'int'), col('Сумма', 'money', true), col('Доля расходов', 'percent'), col('К выручке', 'percent')],
        rows: byCategory(expenses).map(([k, xs, n]) => [k, xs.length, n, share(n, sum(expenses, (o) => o.amountKop)), now.expense === null ? null : share(n, now.total)]),
        total: ['Итого', expenses.length, sum(expenses, (o) => o.amountKop), expenses.length > 0 ? 1 : null, now.expense === null ? null : share(now.expense, now.total)],
        empty: q.to < fin.startDate ? untracked : 'Расходов за этот период не внесли.',
      },
      {
        title: 'Взносы, займы и выплаты собственнику',
        columns: [col('Статья', 'text'), col('Операций', 'int'), col('Поступило', 'money'), col('Выплачено', 'money')],
        rows: byCategory(other.filter(isFinancing)).map(([k, xs]) => [k, xs.length, sum(xs.filter((o) => o.kind === 'income'), (o) => o.amountKop), sum(xs.filter((o) => o.kind === 'expense'), (o) => o.amountKop)]),
        empty: 'Таких операций за этот период нет.',
      },
      {
        title: 'Остатки на счетах',
        columns: [col('Счёт', 'text'), col('На начало', 'money'), col('Поступило', 'money'), col('Списано', 'money'), col('Перемещения', 'money'), col('На конец', 'money')],
        rows: accounts,
        total: ['Итого', ...[1, 2, 3, 4, 5].map((i) => sum(accounts, (r) => Number(r[i])))],
      },
      {
        title: 'По дням',
        columns: [col('День', 'date'), col('Выручка', 'money', true), col('Получено денег', 'money'), col('Расходы', 'money'), col('Результат', 'money')],
        rows: days,
        total: ['Итого', now.total, now.money, now.expense, now.result],
        empty: 'За этот период операций не было.',
      },
      {
        title: `Долги и обязательства на ${formatDate(DEMO_TODAY)}`,
        columns: [col('Показатель', 'text'), col('Сумма', 'money')],
        rows: [
          ['Пациенты должны клинике', debt],
          ['Клиника должна пациентам: авансы', sum(ctx.data().patients, (p) => p.advanceKop)],
          ['Клиника должна поставщикам', fin.suppliersDueKop],
        ],
      },
    ];
  }

  // ---------------------------------------------------------------- оказанные услуги

  function services(q: ReportQuery): Body {
    const discounts = discountIndex();
    const visits = visitIndex();
    const patients = patientIndex();
    const catalog = new Map(ctx.services().map((s) => [s.id, s]));
    const list = renderedIn(q, q.doctorId);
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
      notes: ['Услуга попадает в отчёт, когда врач закрыл приём, по дате оказания. Оплачена она или нет, значения не имеет.', 'По прейскуранту минус скидки минус возвраты = выручка. Итог равен отчёту «Выручка» за тот же период.', 'Средняя цена услуги считается вместе с бесплатными консультациями.'],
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
      notes: ['Скидка стоит в дне, когда оказана услуга, поэтому сумма равна столбцу «Скидки» в финансовом отчёте.', 'Возвраты сюда не входят: деньги за услугу вернули, но скидкой это не было.', 'Типовую скидку даёт касса по списку управляющей. Разовую просит касса, согласует управляющая.'],
    };
  }

  // ---------------------------------------------------------------- пациенты, посетившие клинику

  function patients(q: ReportQuery): Body {
    const index = patientIndex();
    const visits = visitIndex();
    const came = cameIn(q, q.doctorId);
    const money = groupBy(renderedIn(q, q.doctorId), (r) => r.patientId);
    const next = new Map<string, string>();
    for (const a of ctx.data().appointments) {
      if (a.start <= DEMO_NOW || (a.status !== 'booked' && a.status !== 'confirmed')) continue;
      const known = next.get(a.patientId);
      if (!known || a.start < known) next.set(a.patientId, a.start);
    }
    const byPatient = [...groupBy(came, (a) => a.patientId)].map(([id, list]) => ({ p: index.get(id)!, list, first: list.some((a) => a.firstVisit), next: next.get(id), total: sum(money.get(id) ?? [], amountOf) }));
    const noNext = byPatient.filter((x) => !x.next);
    const shown = (q.view === 'no-next' ? noNext : byPatient).sort((a, b) => b.total - a.total || patientName(a.p).localeCompare(patientName(b.p)));
    const firstCount = byPatient.filter((x) => x.first).length;
    const doctorsOf = (list: Appointment[]) => [...new Set(list.map((a) => doctorName(a.doctorId)))].join(', ');
    const total = sum(byPatient, (x) => x.total);
    const byDoctor = groupBy(came, (a) => a.doctorId);
    const revenueByDoctor = groupBy(renderedIn(q, q.doctorId), (r) => visits.get(r.appointmentId)?.doctorId ?? '');
    const unique = (list: Appointment[]) => new Set(list.map((a) => a.patientId)).size;
    return {
      title: 'Пациенты, посетившие клинику',
      kpis: [
        { label: 'Пациентов', value: byPatient.length, kind: 'int', tone: 'ok' },
        { label: 'Новых', value: firstCount, kind: 'int' },
        { label: 'Повторных', value: byPatient.length - firstCount, kind: 'int' },
        { label: 'Визитов', value: came.length, kind: 'int' },
        { label: 'Без следующей записи', value: share(noNext.length, byPatient.length), kind: 'percent', tone: noNext.length > 0 ? 'warn' : 'ok' },
      ],
      sections: [
        {
          title: 'По врачам',
          columns: [col('Врач', 'text'), col('Пациентов', 'int', true), col('Новых', 'int'), col('Визитов', 'int'), col('Выручка', 'money')],
          rows: [...byDoctor].map(([k, list]): Cell[] => [doctorName(k), unique(list), unique(list.filter((a) => a.firstVisit)), list.length, sum(revenueByDoctor.get(k) ?? [], amountOf)]).sort(desc(1)),
          total: ['Итого', byPatient.length, firstCount, came.length, total],
          empty: 'За этот период визитов не было.',
        },
        {
          title: q.view === 'no-next' ? 'Пациенты без следующей записи' : 'Все пациенты',
          columns: [col('Пациент', 'text'), col('Телефон', 'text'), col('Карта', 'text'), col('Тип', 'text'), col('Визитов', 'int'), col('Последний визит', 'date'), col('Врачи', 'text'), col('Источник', 'text'), col('Выручка', 'money'), col('Долг', 'money'), col('Следующая запись', 'date')],
          rows: shown.map(({ p, list, first, next: at, total: n }): Cell[] => [patientName(p), p.phone, p.cardNo, first ? 'Новый' : 'Повторный', list.length, dayOf(list.map((a) => a.start).sort().at(-1)!), doctorsOf(list), p.source, n, ctx.debtOf(p.id), at ? dayOf(at) : null]),
          total: [`Итого: ${shown.length}`, '', '', '', sum(shown, (x) => x.list.length), '', '', '', sum(shown, (x) => x.total), sum(shown, (x) => ctx.debtOf(x.p.id)), ''],
          empty: q.view === 'no-next' ? 'Все пациенты записаны на следующий визит.' : 'За этот период визитов не было.',
        },
      ],
      notes: ['Посетил клинику — визит состоялся и врач закрыл приём. Неявки, отмены и пациенты, которые сейчас в кресле, сюда не входят.', 'Новый — первый в жизни визит в клинику состоялся в этом периоде.', 'Пациент, который был у двух врачей, посчитан у каждого, а в итоге один раз.', 'Долг — весь долг пациента на сегодня, а не только за этот период.', 'Без следующей записи — не всегда потеря: лечение могло закончиться. Но это список, с которого стоит начинать обзвон.'],
    };
  }

  // ---------------------------------------------------------------- рейтинг врачей

  const workedMinutes = (doctorId: string, p: Period) =>
    sum(ctx.shifts().filter((s) => s.doctorId === doctorId && inPeriod(s.start, p)), (s) => durationMin(s.start, s.end));

  function ranked(p: Period, by: 'total' | 'perHour') {
    const visits = visitIndex();
    const own = groupBy(renderedIn(p), (r) => visits.get(r.appointmentId)?.doctorId ?? '');
    return ctx
      .employees()
      .map((e) => {
        const list = own.get(e.id) ?? [];
        const minutes = workedMinutes(e.id, p);
        const total = sum(list, amountOf);
        return { e, minutes, total, visits: visitsOf(list), average: averageVisit(list), perHour: minutes > 0 ? Math.round((total * 60) / minutes / 100) * 100 : null };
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
    const list = ranked(q, by);
    const prev = previousPeriod(query);
    const before = hasData(prev) ? ranked(prev, by) : [];
    const total = sum(list, (x) => x.total);
    const minutes = sum(list, (x) => x.minutes);
    const perHour = minutes > 0 ? Math.round((total * 60) / minutes / 100) * 100 : null;
    const place = (id: string) => before.findIndex((x) => x.e.id === id) + 1 || null;
    const all = renderedIn(q);
    return {
      title: 'Рейтинг врачей по выработке',
      // Показываем дни, которые посчитаны на самом деле, а не выбранные.
      ...(q.from <= q.to && { period: `${formatDate(q.from)} – ${formatDate(q.to)}` }),
      kpis: [
        { label: 'Выработка всех врачей', value: total, kind: 'money', tone: 'ok' },
        { label: 'Выработка в час', value: perHour, kind: 'money' },
        { label: 'Средний чек визита', value: averageVisit(all), kind: 'money' },
        { label: by === 'total' ? 'Первое место' : 'Первое место в час', value: list[0]?.e.shortName ?? null, kind: 'text' },
      ],
      sections: [
        {
          title: by === 'total' ? 'По сумме выработки' : 'По выработке в час',
          columns: [col('Место', 'int'), col('Врач', 'text'), col('Специальность', 'text'), col('Выработка', 'money', by === 'total'), col('Доля', 'percent'), col('Отработано', 'minutes'), col('Выработка в час', 'money', by === 'perHour'), col('Визитов', 'int'), col('Средний чек', 'money'), col('Место в прошлом периоде', 'int')],
          rows: list.map((x, i): Cell[] => [i + 1, x.e.shortName, x.e.specialty, x.total, share(x.total, total), x.minutes, x.perHour, x.visits, x.average, place(x.e.id)]),
          total: ['', 'Итого', '', total, total > 0 ? 1 : null, minutes, perHour, visitsOf(all), averageVisit(all), ''],
          empty: 'Законченных смен в этом периоде нет.',
        },
      ],
      notes: [
        'Выработка — оказанные услуги после скидок и возвратов, по дате оказания. Та же цифра, что в отчёте «Выручка» за эти дни.',
        'Выработка в час — выработка, делённая на время смен по расписанию вместе с пустыми окнами.',
        'Сегодняшний день не учтён: смены ещё идут. Он появится в рейтинге завтра.',
        'Сумма зависит от числа смен и специальности: ортопед с коронками всегда будет выше терапевта. Работу врачей честнее сравнивать в час и внутри одной специальности.',
        `Прошлый период: ${formatDate(prev.from)} – ${formatDate(prev.to)}.`,
      ],
    };
  }

  return { finance, services, discounts: discountsReport, patients, rating };
}
