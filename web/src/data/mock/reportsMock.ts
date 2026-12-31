/**
 * Демо-сервер отчётов (ОТЧ-01…06). В бою это SQL-представления только на чтение.
 * Выручка = оказанные услуги по цене со скидкой, по дате оказания. Деньги = чеки, по дате чека.
 * Это разные цифры: разница между ними — долги, авансы и погашение старых долгов.
 */
import { canCall, unreachable } from '../../domain/contacts';
import { amountOf } from '../../domain/appointment';
import type { DiscountEntry, MockReceipt } from './billingMock';
import { createManagerReports, type DoctorKpiSource, type FinanceData } from './managerReportsMock';
import { holdsSlot } from '../../domain/appointment';
import { KPI_LABEL, type KpiMetric } from '../../domain/doctorKpi';
import { formatKop } from '../../domain/money';
import { REPORTS, type Cell, type Report, type ReportBreakdown, type ReportColumn, type ReportSection } from '../../domain/reports';
import { addDays, clinicParts, durationMin, formatDate, formatMonth, hhmm, monthEnd, monthStart, weekdayMon0 } from '../../domain/time';
import type { Appointment, CashShift, Employee, IdsKind, Patient, PaymentMethod, Permission, Receipt, RenderedService, RevenuePlanLine, Room, Service, Shift } from '../../domain/types';
import { ApiError, type ReportQuery, type ReportsApi } from '../contract';
import { COUNT_DIFF, type StockUsage } from './backofficeMock';
import { DEMO_TODAY } from './fixtures';
import { reportToXlsx } from '../xlsx';

interface Ctx {
  require: (p: Permission) => void;
  can: (p: Permission) => boolean;
  audit: (action: string, details: string) => void;
  delay: <T>(v: T) => Promise<T>;
  viewerDoctorId: () => string | undefined;
  /** Все врачи, включая уволенных: их выработка из отчётов не пропадает. */
  employees: () => Employee[];
  rooms: () => Room[];
  services: () => Service[];
  shifts: () => Shift[];
  cashShifts: () => CashShift[];
  data: () => { patients: Patient[]; appointments: Appointment[]; rendered: RenderedService[]; receipts: MockReceipt[] };
  debtOf: (patientId: string) => number;
  stockUsage: (from: string, to: string) => StockUsage[];
  kpi: DoctorKpiSource;
  discounts: () => DiscountEntry[];
  finance: () => FinanceData;
  doctorKpi: (from: string, to: string, metric?: KpiMetric) => Omit<Report, 'name' | 'period'>;
}

/** СБП проходит через тот же терминал, что и карты, и отдельно не считается. */
const METHODS = { cash: 'Наличные', card: 'Карта' } satisfies Partial<Record<PaymentMethod, string>>;
const METHOD_CODES = Object.keys(METHODS) as (keyof typeof METHODS)[];
/** Направления клиники из ТЗ. Эндодонтия входит в терапию, имплантация пока неотделима от хирургии. */
const DIRECTION: Record<IdsKind, string> = { therapy: 'Терапия', endo: 'Терапия', surgery: 'Хирургия и имплантация', ortho: 'Ортопедия', hygiene: 'Гигиена' };
const BY_LABEL: Record<ReportBreakdown, string> = { doctor: 'Врач', service: 'Услуга', direction: 'Направление', method: 'Способ оплаты', patient: 'Пациент', day: 'День' };

const sum = <T>(list: T[], f: (x: T) => number) => list.reduce((n, x) => n + f(x), 0);
const share = (part: number, whole: number) => (whole > 0 ? part / whole : null);
const groupBy = <T>(list: T[], key: (x: T) => string) => {
  const m = new Map<string, T[]>();
  for (const x of list) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  return m;
};
const col = (label: string, kind: ReportColumn['kind'], bar?: boolean): ReportColumn => ({ label, kind, bar });
const dayOf = (iso: string) => clinicParts(iso).date;
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
const amount = amountOf;
/** Возврат уменьшает полученное. */
const sign = (r: Receipt) => (r.refund ? -1 : 1);
const receiptSum = (r: Receipt) => sign(r) * sum(r.tenders, (t) => t.amountKop);
const byMethod = (list: Receipt[], method: PaymentMethod) => sum(list, (r) => sign(r) * sum(r.tenders.filter((t) => t.method === method), (t) => t.amountKop));
/** По убыванию числа в столбце i. */
const desc = (i: number) => (a: Cell[], b: Cell[]) => Number(b[i]) - Number(a[i]);

const isMetric = (v: string | undefined): v is KpiMetric => v !== undefined && Object.hasOwn(KPI_LABEL, v);

/** Чем старше долг, тем меньше шансов его вернуть: сроки — стандартные для работы с дебиторкой. */
const AGES: [string, number, number][] = [['До 30 дней', 0, 30], ['31–60 дней', 31, 60], ['61–90 дней', 61, 90], ['Больше 90 дней', 91, Infinity]];

export function createReportsMock(ctx: Ctx): ReportsApi {
  const { require, can, audit, delay } = ctx;
  const manager = createManagerReports(ctx);
  const plans = new Map<string, RevenuePlanLine[]>([
    [
      '2027-02',
      [
        { amountKop: 250_000_000 },
        { doctorId: 'd-orlova', amountKop: 65_000_000 },
        { doctorId: 'd-belov', amountKop: 80_000_000 },
        { doctorId: 'd-zhukova', amountKop: 45_000_000 },
        { doctorId: 'd-novikov', amountKop: 60_000_000 },
      ],
    ],
  ]);

  const patientName = (id: string) => {
    const p = ctx.data().patients.find((x) => x.id === id);
    return p ? [p.lastName, p.firstName, p.middleName].filter(Boolean).join(' ') : '—';
  };
  const doctorName = (id: string | undefined) => ctx.employees().find((e) => e.id === id)?.shortName ?? '—';

  /** Строки отчётов опираются на связь «начисление → визит → врач»; карта вместо поиска на каждую строку. */
  const visitIndex = () => new Map(ctx.data().appointments.map((a) => [a.id, a]));
  const renderedIn = (from: string, to: string) => ctx.data().rendered.filter((r) => dayOf(r.renderedAt) >= from && dayOf(r.renderedAt) <= to);
  const receiptsIn = (from: string, to: string) => ctx.data().receipts.filter((r) => dayOf(r.createdAt) >= from && dayOf(r.createdAt) <= to);
  const visitsIn = (from: string, to: string) => ctx.data().appointments.filter((a) => dayOf(a.start) >= from && dayOf(a.start) <= to);

  const money = (list: RenderedService[]) => {
    const total = sum(list, amount);
    const paid = sum(list, (r) => r.paidKop);
    return { total, paid, due: total - paid };
  };
  const visitsOf = (list: RenderedService[]) => new Set(list.map((r) => r.appointmentId)).size;
  /** До целых рублей. Визиты без суммы (бесплатная консультация) занизили бы средний чек. */
  const averageVisit = (list: RenderedService[]) => {
    const n = visitsOf(list.filter((r) => amount(r) > 0));
    return n > 0 ? Math.round(sum(list, amount) / n / 100) * 100 : null;
  };

  function revenue({ from, to, by = 'doctor', doctorId }: ReportQuery): Omit<Report, 'name' | 'period'> {
    const visits = visitIndex();
    const services = new Map(ctx.services().map((s) => [s.id, s]));
    const inScope = (doctor?: string) => !doctorId || by === 'method' || doctor === doctorId;
    const list = renderedIn(from, to).filter((r) => inScope(visits.get(r.appointmentId)?.doctorId));
    const { total, paid, due } = money(list);
    const received = receiptsIn(from, to);
    const kpis: Report['kpis'] = [
      { label: 'Выручка', value: total, kind: 'money', tone: 'ok' },
      { label: 'Из неё оплачено', value: paid, kind: 'money' },
      { label: 'Из неё не оплачено', value: due, kind: 'money', tone: due > 0 ? 'warn' : undefined },
      { label: 'Средний чек визита', value: averageVisit(list), kind: 'money' },
      // Чек не привязан к врачу: по одному врачу эта цифра была бы суммой всей клиники.
      ...(doctorId && by !== 'method' ? [] : [{ label: 'Получено денег по чекам', value: sum(received, receiptSum), kind: 'money' as const }]),
    ];
    const notes = [
      'Выручка — оказанные услуги по цене со скидкой, по дате оказания. Визит, который врач ещё не закрыл, в неё не входит.',
      'Получено денег — чеки за период. Сюда входит погашение старых долгов и не входит зачёт аванса, поэтому сумма может отличаться от «оплачено».',
    ];

    if (by === 'method') {
      const all = sum(received, receiptSum);
      const rows = METHOD_CODES.map((m): Cell[] => [METHODS[m], received.filter((r) => r.tenders.some((t) => t.method === m)).length, byMethod(received, m), share(byMethod(received, m), all)]);
      return {
        title: 'Выручка',
        kpis,
        notes: [...notes, 'Чек со смешанной оплатой посчитан в каждом своём способе, в итоге — один раз.'],
        sections: [{ title: 'Получено денег по способам оплаты', columns: [col('Способ оплаты', 'text'), col('Чеков', 'int'), col('Получено', 'money', true), col('Доля', 'percent')], rows: rows.sort(desc(2)), total: ['Итого', received.filter((r) => receiptSum(r) > 0).length, all, all > 0 ? 1 : null] }],
      };
    }

    const key: Record<Exclude<ReportBreakdown, 'method'>, (r: RenderedService) => string> = {
      doctor: (r) => visits.get(r.appointmentId)?.doctorId ?? '',
      service: (r) => r.name,
      direction: (r) => DIRECTION[services.get(r.serviceId)?.idsKind ?? 'therapy'],
      patient: (r) => r.patientId,
      day: (r) => dayOf(r.renderedAt),
    };
    const label = (k: string) => (by === 'doctor' ? doctorName(k) : by === 'patient' ? patientName(k) : k);
    const rows = [...groupBy(list, key[by])].map(([k, rs]): Cell[] => {
      const m = money(rs);
      return [label(k), visitsOf(rs), sum(rs, (r) => r.qty), m.total, share(m.total, total), m.paid, m.due];
    });
    if (by === 'day') rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    else rows.sort(desc(3));
    return {
      title: 'Выручка',
      kpis,
      notes,
      sections: [
        {
          title: `Выручка: ${BY_LABEL[by].toLowerCase()}`,
          columns: [col(BY_LABEL[by], by === 'day' ? 'date' : 'text'), col('Визитов', 'int'), col('Услуг', 'int'), col('Выручка', 'money', true), col('Доля', 'percent'), col('Оплачено', 'money'), col('Не оплачено', 'money')],
          rows,
          total: ['Итого', visitsOf(list), sum(list, (r) => r.qty), total, total > 0 ? 1 : null, paid, due],
          empty: 'За этот период услуг не оказано.',
        },
      ],
    };
  }

  /** Часы смен, занятые визитами, и время, потерянное на неявках. */
  function loadRows(from: string, to: string, pickKey: (x: { doctorId: string; roomId: string }) => string, label: (id: string) => string) {
    const visits = visitsIn(from, to);
    const shifts = groupBy(ctx.shifts().filter((s) => dayOf(s.start) >= from && dayOf(s.start) <= to), pickKey);
    return [...shifts]
      .map(([k, list]): Cell[] => {
        const own = visits.filter((a) => pickKey(a) === k);
        const held = own.filter(holdsSlot);
        const work = sum(list, (s) => durationMin(s.start, s.end));
        const busy = sum(held, (a) => durationMin(a.start, a.end));
        return [label(k), list.length, work, busy, share(busy, work), held.length, sum(own.filter((a) => a.status === 'no_show'), (a) => durationMin(a.start, a.end))];
      })
      .sort(desc(4));
  }
  const loadSection = (title: string, first: string, rows: Cell[][]): ReportSection => {
    const at = (i: number) => sum(rows, (r) => Number(r[i]));
    return {
      title,
      columns: [col(first, 'text'), col('Смен', 'int'), col('Рабочее время', 'minutes'), col('Занято визитами', 'minutes'), col('Загрузка', 'percent', true), col('Визитов', 'int'), col('Потеряно на неявках', 'minutes')],
      rows,
      total: ['Итого', at(1), at(2), at(3), share(at(3), at(2)), at(5), at(6)],
      empty: 'В этом периоде нет смен.',
    };
  };

  function load({ from, to }: ReportQuery): Omit<Report, 'name' | 'period'> {
    const chairs = loadRows(from, to, (x) => x.roomId, (id) => ctx.rooms().find((r) => r.id === id)?.name ?? '—');
    const doctors = loadRows(from, to, (x) => x.doctorId, doctorName);
    const work = sum(chairs, (r) => Number(r[2]));
    const busy = sum(chairs, (r) => Number(r[3]));
    return {
      title: 'Загрузка кресел и врачей',
      kpis: [
        { label: 'Загрузка кресел', value: share(busy, work), kind: 'percent', tone: 'ok' },
        { label: 'Свободно', value: work - busy, kind: 'minutes' },
        { label: 'Потеряно на неявках', value: sum(chairs, (r) => Number(r[6])), kind: 'minutes', tone: 'warn' },
      ],
      sections: [loadSection('По креслам', 'Кабинет', chairs), loadSection('По врачам', 'Врач', doctors)],
      notes: ['Загрузка — время визитов по записи к времени смен. Отменённые визиты и неявки кресло не занимают, технический перерыв в смену не входит.', 'Сегодняшний день учтён целиком, вместе с визитами, которые ещё впереди.'],
    };
  }

  function visitsReport({ from, to }: ReportQuery): Omit<Report, 'name' | 'period'> {
    const list = visitsIn(from, to);
    const done = list.filter((a) => a.status === 'completed');
    const noShow = list.filter((a) => a.status === 'no_show');
    const cancelled = list.filter((a) => a.status === 'cancelled');
    const finished = done.length + noShow.length + cancelled.length;
    const cameFirst = new Set(done.filter((a) => a.firstVisit).map((a) => a.patientId));
    const came = new Set(done.map((a) => a.patientId));
    const minutes = (xs: Appointment[]) => sum(xs, (a) => durationMin(a.start, a.end));
    const revenueByVisit = groupBy(ctx.data().rendered, (r) => r.appointmentId);
    const money = (xs: Appointment[]) => sum(xs, (a) => sum(revenueByVisit.get(a.id) ?? [], amount));

    const lost = [...groupBy([...noShow, ...cancelled], (a) => (a.status === 'no_show' ? 'Не пришёл, не предупредил' : `Отмена: ${(a.cancelReason ?? 'причина не указана').toLowerCase()}`))]
      .map(([k, xs]): Cell[] => [k, xs.length, share(xs.length, finished), minutes(xs)])
      .sort(desc(1));
    const sources = [...groupBy(list, (a) => a.source || ctx.data().patients.find((p) => p.id === a.patientId)?.source || 'Не указан')]
      .map(([k, xs]): Cell[] => {
        const came = xs.filter((a) => a.status === 'completed');
        return [k, xs.length, xs.filter((a) => a.firstVisit).length, came.length, money(came)];
      })
      .sort(desc(1));
    const moves = list.flatMap((a) => a.reschedules ?? []);
    return {
      title: 'Визиты и пациенты',
      kpis: [
        { label: 'Состоялось визитов', value: done.length, kind: 'int', tone: 'ok' },
        { label: 'Неявки', value: share(noShow.length, finished), kind: 'percent', tone: 'warn' },
        { label: 'Отмены', value: share(cancelled.length, finished), kind: 'percent' },
        { label: 'Новых пациентов', value: cameFirst.size, kind: 'int' },
        { label: 'Повторных пациентов', value: [...came].filter((id) => !cameFirst.has(id)).length, kind: 'int' },
      ],
      sections: [
        { title: 'Почему визиты не состоялись', columns: [col('Причина', 'text'), col('Визитов', 'int', true), col('Доля от всех', 'percent'), col('Освободилось времени', 'minutes')], rows: lost, total: ['Итого', noShow.length + cancelled.length, share(noShow.length + cancelled.length, finished), minutes([...noShow, ...cancelled])], empty: 'Неявок и отмен не было.' },
        { title: 'Откуда записываются', columns: [col('Источник записи', 'text'), col('Записей', 'int', true), col('Из них первичных', 'int'), col('Состоялось', 'int'), col('Выручка', 'money')], rows: sources, total: ['Итого', list.length, list.filter((a) => a.firstVisit).length, done.length, money(done)], empty: 'Записей не было.' },
        { title: 'Переносы', columns: [col('Причина', 'text'), col('Переносов', 'int', true)], rows: [...groupBy(moves, (m) => m.reason)].map(([k, xs]): Cell[] => [k, xs.length]).sort(desc(1)), total: ['Итого', moves.length], empty: 'Переносов не было.' },
      ],
      notes: ['Доли неявок и отмен считаются от визитов, у которых уже есть исход. Будущие и идущие визиты в них не входят.', 'Новый пациент — первый в жизни визит в клинику состоялся в этом периоде.'],
    };
  }

  const workdays = (from: string, to: string) => {
    let n = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) if (weekdayMon0(d) !== 6) n += 1;
    return n;
  };

  function planReport({ to }: ReportQuery): Omit<Report, 'name' | 'period'> {
    const from = monthStart(to);
    const end = monthEnd(to);
    const lines = plans.get(to.slice(0, 7)) ?? [];
    const visits = visitIndex();
    const fact = groupBy(renderedIn(from, end), (r) => visits.get(r.appointmentId)?.doctorId ?? '');
    // Сегодня ещё не закончилось: план «к сегодня» считается по вчерашний рабочий день включительно.
    const passed = end < DEMO_TODAY ? 1 : from > DEMO_TODAY ? 0 : workdays(from, addDays(DEMO_TODAY, -1)) / workdays(from, end);
    const row = (label: string, plan: number | undefined, factKop: number): Cell[] => {
      const due = plan === undefined ? null : Math.round(plan * passed);
      return [label, plan ?? null, factKop, plan ? factKop / plan : null, due, due === null ? null : factKop - due];
    };
    const planOf = (doctorId?: string) => lines.find((l) => l.doctorId === doctorId)?.amountKop;
    const total = sum([...fact.values()].flat(), amount);
    const clinic = row('Клиника', planOf(), total);
    const doctorsPlan = sum(lines.filter((l) => l.doctorId), (l) => l.amountKop);
    const mismatch = planOf() !== undefined && doctorsPlan > 0 && doctorsPlan !== planOf();
    return {
      title: 'План и факт выручки',
      kpis: [
        { label: 'План на месяц', value: clinic[1], kind: 'money' },
        { label: 'Факт', value: total, kind: 'money', tone: 'ok' },
        { label: 'Выполнено', value: clinic[3], kind: 'percent' },
        { label: 'Отклонение от графика', value: clinic[5], kind: 'money', tone: Number(clinic[5]) < 0 ? 'warn' : undefined },
      ],
      sections: [
        {
          title: 'По врачам',
          columns: [col('Врач', 'text'), col('План на месяц', 'money'), col('Факт', 'money'), col('Выполнено', 'percent', true), col('Должно быть к сегодня', 'money'), col('Отклонение', 'money')],
          // Уволенный остаётся в отчёте, пока у него в этом месяце есть план или выручка.
          rows: ctx.employees().filter((e) => !e.dismissed || planOf(e.id) !== undefined || fact.has(e.id)).map((e) => row(e.shortName, planOf(e.id), sum(fact.get(e.id) ?? [], amount))),
          total: clinic,
        },
      ],
      warning: mismatch ? `Сумма планов врачей (${formatKop(doctorsPlan)}) не равна плану клиники (${formatKop(planOf()!)}).` : undefined,
      notes: ['Факт — выручка, та же цифра, что в отчёте «Выручка».', '«Должно быть к сегодня» — доля плана по прошедшим рабочим дням (все дни, кроме воскресенья).'],
    };
  }

  const shiftDate = (s: CashShift) => dayOf(s.openedAt);
  const visibleShifts = () => {
    const all = [...ctx.cashShifts()].reverse();
    // Матрица ролей ТЗ: администратор видит только свою, то есть текущую смену.
    return can('report.clinic.view') ? all : all.slice(0, 1);
  };

  function shiftReport({ shift }: ReportQuery): Omit<Report, 'name'> {
    const s = shift === undefined ? visibleShifts()[0] : ctx.cashShifts().find((x) => x.number === shift);
    if (!s) throw new ApiError('NOT_FOUND', 'Смена не найдена.');
    if (!visibleShifts().includes(s)) throw new ApiError('PERMISSION_DENIED', 'Прошлые смены видит только управляющая.');
    const list = ctx
      .data()
      .receipts.filter((r) => (r.shift === undefined ? ctx.cashShifts().find((x) => shiftDate(x) === dayOf(r.createdAt)) === s : r.shift === s.number))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.number.localeCompare(b.number));
    const total = sum(list, receiptSum);
    const z = s.zReport;
    const zTotal = z && sum(METHOD_CODES, (m) => z[m]);
    const failed = list.filter((r) => r.status !== 'done');
    const failedSum = sum(failed, receiptSum);
    const diff = z ? total - zTotal! : null;
    const explained = diff === failedSum;
    return {
      title: 'Касса за смену',
      period: `Смена № ${s.number}, ${formatDate(s.openedAt)}`,
      kpis: [
        { label: 'Принято за смену', value: total, kind: 'money', tone: 'ok' },
        { label: 'Чеков', value: list.length, kind: 'int' },
        { label: 'Расхождение с Z-отчётом', value: diff, kind: 'money', tone: diff === null ? undefined : diff === 0 ? 'ok' : 'warn' },
      ],
      warning:
        diff
          ? `Система и ККТ расходятся на ${formatKop(Math.abs(diff))}. ${explained ? `Причина: не пробиты чеки ${failed.map((r) => `№ ${r.number}`).join(', ')}. Оформите чек коррекции.` : 'Чеки системы расхождение не объясняют: сверьте ленту ККТ со списком ниже.'}`
          : !z && failed.length > 0
            ? `Не пробиты на ККТ: ${failed.map((r) => `№ ${r.number}`).join(', ')}. Исправьте до закрытия смены, иначе Z-отчёт не сойдётся.`
            : undefined,
      sections: [
        {
          title: 'Сверка с Z-отчётом',
          columns: [col('Способ оплаты', 'text'), col('По чекам МиниМис', 'money'), col('По Z-отчёту ККТ', 'money'), col('Расхождение', 'money')],
          rows: METHOD_CODES.map((m): Cell[] => [METHODS[m], byMethod(list, m), z?.[m] ?? null, z ? byMethod(list, m) - z[m] : null]),
          total: ['Итого', total, zTotal ?? null, diff],
        },
        {
          title: 'Чеки смены',
          columns: [col('Чек', 'text'), col('Время', 'text'), col('Пациент', 'text'), col('Признак расчёта', 'text'), ...METHOD_CODES.map((m) => col(METHODS[m], 'money')), col('ККТ', 'text')],
          rows: list.map((r): Cell[] => [r.number, hhmm(r.createdAt), patientName(r.patientId), `${r.refund ? 'Возврат. ' : ''}${[...new Set(r.lines.map((l) => l.attribute))].join(', ')}`, ...METHOD_CODES.map((m) => byMethod([r], m)), r.status === 'done' ? 'Пробит' : 'Не пробит']),
          total: ['Итого', '', '', '', ...METHOD_CODES.map((m) => byMethod(list, m)), ''],
          empty: 'Чеков в этой смене ещё нет.',
        },
      ],
      notes: [`Кассир: ${s.cashier}. Открыта в ${hhmm(s.openedAt)}${s.closedAt ? `, закрыта в ${hhmm(s.closedAt)}` : ', ещё не закрыта: данные Z-отчёта появятся после закрытия'}.`, 'Чек на передачу в долг входит в список с нулевой суммой: денег по нему не получено.'],
    };
  }

  function debtors(): Omit<Report, 'name'> {
    const { patients, rendered } = ctx.data();
    const rows = patients
      .map((p) => ({ p, debt: ctx.debtOf(p.id) }))
      .filter((x) => x.debt > 0)
      .map(({ p, debt }): Cell[] => {
        const since = rendered
          .filter((r) => r.patientId === p.id && amount(r) > r.paidKop && (r.creditedAt || dayOf(r.renderedAt) < DEMO_TODAY))
          .map((r) => dayOf(r.renderedAt))
          .sort()[0];
        return [patientName(p.id), p.phone, unreachable(p) ? 'Связи нет: не звонить, согласия на сообщения нет' : canCall(p) ? 'Можно звонить' : 'Только сообщения', since, Math.round((Date.parse(DEMO_TODAY) - Date.parse(since)) / 86_400_000), debt];
      })
      .sort(desc(5));
    const now = Date.parse(DEMO_TODAY);
    const visits = visitIndex();
    // Тот же отбор, что в debtOf: сегодняшний неоплаченный визит ещё не долг.
    const unpaid = rendered
      .filter((r) => amount(r) > r.paidKop && (r.creditedAt || dayOf(r.renderedAt) < DEMO_TODAY))
      .map((r) => ({ r, due: amount(r) - r.paidKop, days: Math.round((now - Date.parse(dayOf(r.renderedAt))) / 86_400_000) }))
      .sort((a, b) => b.days - a.days);
    const unpaidSum = sum(unpaid, (x) => x.due);
    const ages = AGES.map(([label, min, max]): Cell[] => {
      const xs = unpaid.filter((x) => x.days >= min && x.days <= max);
      return [label, new Set(xs.map((x) => x.r.patientId)).size, sum(xs, (x) => x.due), share(sum(xs, (x) => x.due), unpaidSum)];
    });
    const advances = patients.filter((p) => p.advanceKop > 0).map((p): Cell[] => [patientName(p.id), p.phone, p.advanceKop]).sort(desc(2));
    const debt = sum(rows, (r) => Number(r[5]));
    return {
      title: 'Долги пациентов и авансы',
      period: `на ${formatDate(DEMO_TODAY)}`,
      kpis: [
        { label: 'Пациенты должны клинике', value: debt, kind: 'money', tone: debt > 0 ? 'warn' : 'ok' },
        { label: 'Должников', value: rows.length, kind: 'int' },
        { label: 'Авансы пациентов', value: sum(advances, (r) => Number(r[2])), kind: 'money' },
      ],
      sections: [
        { title: 'Должники', columns: [col('Пациент', 'text'), col('Телефон', 'text'), col('Связь', 'text'), col('Долг с', 'date'), col('Дней', 'int'), col('Долг', 'money', true)], rows, total: ['Итого', '', '', '', '', debt], empty: 'Долгов нет.' },
        { title: 'Возраст долга', columns: [col('Срок', 'text'), col('Должников', 'int'), col('Долг', 'money', true), col('Доля', 'percent')], rows: ages, total: ['Итого', rows.length, unpaidSum, unpaidSum > 0 ? 1 : null] },
        {
          title: 'За какие услуги',
          columns: [col('Пациент', 'text'), col('Услуга', 'text'), col('Врач', 'text'), col('Оказана', 'date'), col('Стоимость', 'money'), col('Оплачено', 'money'), col('Долг', 'money')],
          rows: unpaid.map(({ r, due }): Cell[] => [patientName(r.patientId), r.name, doctorName(visits.get(r.appointmentId)?.doctorId), dayOf(r.renderedAt), amount(r), r.paidKop, due]),
          total: ['Итого', '', '', '', sum(unpaid, (x) => amount(x.r)), sum(unpaid, (x) => x.r.paidKop), unpaidSum],
          empty: 'Долгов нет.',
        },
        { title: 'Авансы', columns: [col('Пациент', 'text'), col('Телефон', 'text'), col('Аванс', 'money')], rows: advances, total: ['Итого', '', sum(advances, (r) => Number(r[2]))], empty: 'Авансов нет.' },
      ],
      notes: ['Сегодняшние визиты, которые ещё ждут оплаты, долгом не считаются: они в очереди «К оплате» в «Кассе».', 'Аванс — деньги пациента, а не выручка: он станет ею, когда услуга будет оказана.'],
    };
  }

  function myOutput({ from, to }: ReportQuery): Omit<Report, 'name' | 'period'> {
    const me = ctx.viewerDoctorId();
    if (!me) throw new ApiError('PERMISSION_DENIED', 'Пользователь не связан с врачом.');
    const visits = visitIndex();
    const list = renderedIn(from, to).filter((r) => visits.get(r.appointmentId)?.doctorId === me);
    const total = sum(list, amount);
    const own = visitsIn(from, to).filter((a) => a.doctorId === me);
    const [mine] = loadRows(from, to, (x) => x.doctorId, (id) => id).filter((r) => r[0] === me);
    return {
      title: 'Моя выработка',
      kpis: [
        { label: 'Выработка', value: total, kind: 'money', tone: 'ok' },
        { label: 'Принято визитов', value: own.filter((a) => a.status === 'completed').length, kind: 'int' },
        { label: 'Средний чек визита', value: averageVisit(list), kind: 'money' },
        { label: 'Моя загрузка', value: mine?.[4] ?? null, kind: 'percent' },
        { label: 'Неявки', value: own.filter((a) => a.status === 'no_show').length, kind: 'int' },
      ],
      sections: [
        { title: 'По услугам', columns: [col('Услуга', 'text'), col('Количество', 'int'), col('Сумма', 'money', true), col('Доля', 'percent')], rows: [...groupBy(list, (r) => r.name)].map(([k, rs]): Cell[] => [k, sum(rs, (r) => r.qty), sum(rs, amount), share(sum(rs, amount), total)]).sort(desc(2)), total: ['Итого', sum(list, (r) => r.qty), total, total > 0 ? 1 : null], empty: 'За этот период услуг не оказано.' },
        { title: 'По дням', columns: [col('День', 'date'), col('Визитов', 'int'), col('Сумма', 'money', true)], rows: [...groupBy(list, (r) => dayOf(r.renderedAt))].map(([k, rs]): Cell[] => [k, visitsOf(rs), sum(rs, amount)]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))), total: ['Итого', visitsOf(list), total], empty: 'За этот период услуг не оказано.' },
      ],
      notes: ['Выработка — услуги, которые вы оказали, по цене со скидкой, по дате оказания. Это не расчёт зарплаты.'],
    };
  }

  function materialsReport({ from, to }: ReportQuery): Omit<Report, 'name' | 'period'> {
    const usage = ctx.stockUsage(from, to);
    // Без права на закупочные цены стоимость не уходит с сервера вовсе (решение 23.12).
    const cost = can('materials.cost.view');
    const costOf = (xs: StockUsage[]) => Math.round(sum(xs, (x) => x.costKop));
    const rows = [...groupBy(usage, (x) => x.name)]
      .map(([k, xs]) => {
        const qty = (f: (x: StockUsage) => boolean) => sum(xs.filter(f), (x) => x.qty);
        const cells: Cell[] = [k, xs[0].category, xs[0].unit, qty((x) => x.reason === 'Расход на приёмах'), qty((x) => x.reason !== 'Расход на приёмах' && x.reason !== COUNT_DIFF), qty((x) => x.reason === COUNT_DIFF)];
        return cost ? [...cells, costOf(xs)] : cells;
      })
      .sort((a, b) => (cost ? desc(6)(a, b) : String(a[0]).localeCompare(String(b[0]))));
    const reasons = [...groupBy(usage, (x) => x.reason)].map(([k, xs]): Cell[] => [k, new Set(xs.map((x) => x.name)).size, ...(cost ? [costOf(xs)] : [])]).sort(desc(cost ? 2 : 1));
    const losses = usage.filter((x) => x.reason !== 'Расход на приёмах');
    return {
      title: 'Расход материалов',
      kpis: [
        { label: 'Материалов израсходовано', value: rows.length, kind: 'int' },
        ...(cost
          ? [
              { label: 'Стоимость расхода', value: costOf(usage), kind: 'money' as const },
              { label: 'Из неё потери', value: costOf(losses), kind: 'money' as const, tone: costOf(losses) > 0 ? ('warn' as const) : undefined },
            ]
          : []),
      ],
      sections: [
        {
          title: 'По материалам',
          columns: [col('Материал', 'text'), col('Группа', 'text'), col('Единица', 'text'), col('На приёмы', 'int'), col('Брак, бой, недостача', 'int'), col('Недостача по инвентаризации', 'int'), ...(cost ? [col('Стоимость', 'money', true)] : [])],
          rows,
          total: cost ? ['Итого', '', '', '', '', '', costOf(usage)] : undefined,
          empty: 'За этот период списаний не было.',
        },
        { title: 'По причинам', columns: [col('Причина', 'text'), col('Материалов', 'int'), ...(cost ? [col('Стоимость', 'money', true)] : [])], rows: reasons, empty: 'За этот период списаний не было.' },
      ],
      notes: ['Расход списывают вручную: если списание не внесли, в отчёте его нет. Перемещения между складами расходом не считаются.', 'Излишек, найденный инвентаризацией, показан со знаком минус.'],
    };
  }

  function build(q: ReportQuery): Report {
    const def = REPORTS.find((r) => r.name === q.name);
    if (!def) throw new ApiError('NOT_FOUND', 'Такого отчёта нет.');
    if (!def.anyOf.some(can)) throw new ApiError('PERMISSION_DENIED', 'Недостаточно прав для этого отчёта.');
    if (q.name === 'shift') return { name: q.name, ...shiftReport(q) };
    if (q.name === 'debtors') return { name: q.name, ...debtors() };
    if (!isDate(q.from) || !isDate(q.to) || q.from > q.to) throw new ApiError('VALIDATION', 'Проверьте период отчёта.');
    if (q.name === 'plan') return { name: q.name, period: formatMonth(q.to), ...planReport(q) };
    const make = { ...manager, 'doctor-kpi': (x: ReportQuery) => ctx.doctorKpi(x.from, x.to, isMetric(x.view) ? x.view : undefined), revenue, load, visits: visitsReport, 'my-output': myOutput, materials: materialsReport }[q.name];
    return { name: q.name, period: `${formatDate(q.from)} – ${formatDate(q.to)}`, ...make(q) };
  }

  const assertMonth = (month: string) => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ApiError('VALIDATION', 'Укажите месяц.');
  };

  return {
    async report(q) {
      require('report.view');
      return delay(build(q));
    },

    async exportReport(q) {
      require('report.view');
      const report = build(q);
      // В выгрузке ФИО, телефоны и деньги: файл уходит из системы, поэтому факт пишется в журнал.
      audit('report.exported', `${report.title}, ${report.period}`);
      return delay({ fileName: `${report.title}, ${report.period}`.replace(/[^\p{L}\p{N} .,№–-]/gu, '') + '.xlsx', file: reportToXlsx(report) });
    },

    async cashShifts() {
      require('payment.create');
      return delay(visibleShifts().map((s) => ({ number: s.number, date: shiftDate(s), open: !s.closedAt })));
    },

    async revenuePlan(month) {
      require('report.clinic.view');
      assertMonth(month);
      return delay(structuredClone(plans.get(month) ?? []));
    },

    async saveRevenuePlan(month, lines) {
      require('report.clinic.view');
      assertMonth(month);
      const ids = lines.map((l) => l.doctorId ?? '');
      if (new Set(ids).size !== ids.length) throw new ApiError('VALIDATION', 'План врача указан дважды.');
      if (lines.some((l) => l.doctorId && !ctx.employees().some((e) => e.id === l.doctorId))) throw new ApiError('NOT_FOUND', 'Врач не найден.');
      if (lines.some((l) => !Number.isInteger(l.amountKop) || l.amountKop <= 0)) throw new ApiError('VALIDATION', 'План: сумма больше нуля.');
      plans.set(month, structuredClone(lines));
      audit('revenue_plan.saved', `${month}: строк ${lines.length}`);
      return delay(undefined);
    },
  };
}
