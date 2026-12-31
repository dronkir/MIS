/**
 * Демо-сервер зарплаты. Здесь проверяется то, что в бою обязан держать сервер: права, неизменность утверждённого
 * расчёта, порядок месяцев и то, что схему нельзя поменять задним числом.
 */
import { amountOf } from '../../domain/appointment';
import {
  ADJUSTMENTS,
  PAY_STEPS,
  calculatePay,
  employeeTarget,
  monthName,
  monthStartText,
  type PayFacts,
  type PayIssue,
  type PayScheme,
  type PayScope,
  type PayServiceFact,
  type PayTarget,
  positionName,
  positionTarget,
  schemeProblem,
  versionFor,
} from '../../domain/payroll';
import { payrollSheet } from '../../domain/payrollSheet';
import type { Direction } from '../../domain/pricelist';
import { cellMinutes, type RosterDays, shiftMonth } from '../../domain/roster';
import { positionText, shortNameOf, type StaffMember } from '../../domain/staff';
import { clinicParts, monthEnd } from '../../domain/time';
import type { Appointment, IdsKind, Permission, RenderedService, Service } from '../../domain/types';
import { ApiError, type PayAdjustment, type PayrollApi, type PayrollRow, type PayrollView, type PaySchemeRow } from '../contract';
import { reportToXlsx } from '../xlsx';
import type { createDoctorKpiMock } from './doctorKpiMock';
import { DEMO_NOW, DEMO_TODAY } from './fixtures';
import { paySchemes, PAYROLL_START } from './payrollFixtures';

interface Ctx {
  kpi: ReturnType<typeof createDoctorKpiMock>['collect'];
  require: (p: Permission) => void;
  can: (p: Permission) => boolean;
  audit: (action: string, details: string) => void;
  nextId: (prefix: string) => string;
  delay: <T>(v: T) => Promise<T>;
  who: () => string;
  /** Вход, а не имя: один человек не должен подтвердить расчёт дважды. */
  userKey: () => string;
  members: () => StaffMember[];
  /** Только утверждённые месяцы графика. */
  timesheets: () => { month: string; plan: Record<string, RosterDays>; days: Record<string, RosterDays> }[];
  data: () => { appointments: Appointment[]; rendered: RenderedService[] };
  services: () => Service[];
}

/** Расчёт, отправленный на проверку: суммы больше не пересчитываются. Подписи идут в порядке PAY_STEPS. */
interface Closed {
  signs: { by: string; userKey: string; at: string }[];
  rows: PayrollRow[];
  /** Сколько по каждой услуге уже учтено: разница попадёт в следующий месяц. */
  counted: Map<string, { paidKop: number; renderedKop: number }>;
}

const invalid = (message: string) => new ApiError('VALIDATION', message);
const BY_KIND: Record<IdsKind, Direction> = { therapy: 'therapy', endo: 'therapy', surgery: 'surgery', ortho: 'ortho', hygiene: 'hygiene' };
const POSITION_ORDER: StaffMember['position'][] = ['doctor', 'assistant', 'admin', 'operator', 'manager', 'other'];
const byPosition = (a: { position: StaffMember['position'] }, b: { position: StaffMember['position'] }) => POSITION_ORDER.indexOf(a.position) - POSITION_ORDER.indexOf(b.position);
const monthOf = (iso: string) => clinicParts(iso).date.slice(0, 7);

export function createPayrollMock({ kpi, require, can, audit, nextId, delay, who, userKey, members, timesheets, data, services }: Ctx) {
  const schemes = paySchemes();
  const closed = new Map<string, Closed>();
  const returns = new Map<string, NonNullable<PayrollView['returned']>>();
  const isApproved = (month: string) => closed.get(month)?.signs.length === PAY_STEPS.length;
  const adjustments: (PayAdjustment & { month: string })[] = [];
  const thisMonth = DEMO_TODAY.slice(0, 7);

  const firstOpenMonth = () => {
    let m = PAYROLL_START;
    while (closed.has(m)) m = shiftMonth(m, 1);
    return m;
  };
  const checkMonth = (month: string) => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw invalid('Проверьте месяц.');
    if (month < PAYROLL_START || month > thisMonth) throw invalid('За этот месяц расчёта нет.');
  };
  const assertOpen = (month: string) => {
    if (closed.has(month)) throw new ApiError('PAYROLL_CLOSED', 'Расчёт на проверке или утверждён. Чтобы его изменить, верните его на доработку.');
  };

  const schemeOf = (e: StaffMember, month: string): { scheme: PayScheme | null; personal: boolean } => {
    const own = versionFor(schemes.get(employeeTarget(e.id)) ?? [], month)?.scheme;
    if (own) return { scheme: own, personal: true };
    return { scheme: versionFor(schemes.get(positionTarget(e)) ?? [], month)?.scheme ?? null, personal: false };
  };

  const directionOf = (r: RenderedService): Direction | undefined => {
    const s = services().find((x) => x.id === r.serviceId);
    return s && (s.category?.startsWith('Имплантация') ? 'implant' : BY_KIND[s.idsKind]);
  };

  /** Услуги месяца и поправки к уже закрытым месяцам вместе с визитом, к которому они относятся. */
  const servicesOf = (month: string) => {
    const visits = new Map(data().appointments.map((a) => [a.id, a]));
    const prev = closed.get(shiftMonth(month, -1));
    return data().rendered.flatMap((r) => {
      const visit = visits.get(r.appointmentId);
      const m = monthOf(r.renderedAt);
      if (!visit || m > month || (m < month && !prev)) return [];
      const done = m < month ? (prev!.counted.get(r.id) ?? { paidKop: 0, renderedKop: 0 }) : { paidKop: 0, renderedKop: 0 };
      const fact: PayServiceFact = { direction: directionOf(r), paidKop: r.paidKop - done.paidKop, renderedKop: amountOf(r) - done.renderedKop, ...(m < month && { late: true }) };
      return fact.late && fact.paidKop === 0 && fact.renderedKop === 0 ? [] : [{ visit, fact }];
    });
  };

  /** Был ли ассистент в этом кабинете по табелю, когда начался визит. */
  const assistedBy = (id: string) => {
    const sheets = new Map(timesheets().map((t) => [t.month, t.days[id] ?? {}]));
    return (a: Appointment) => {
      const { date, minuteOfDay } = clinicParts(a.start);
      const cell = sheets.get(date.slice(0, 7))?.[date];
      return cell?.kind === 'work' && cell.position === 'assistant' && cell.shifts.some((s) => s.roomId === a.roomId && s.from <= minuteOfDay && minuteOfDay < s.to);
    };
  };

  const factsFor = (month: string) => {
    const sheet = timesheets().find((t) => t.month === month);
    const metrics = kpi(`${month}-01`, monthEnd(`${month}-01`));
    const workedBefore = (id: string) => timesheets().some((t) => t.month < month && Object.values(t.days[id] ?? {}).some((c) => c.kind === 'work'));
    const rendered = servicesOf(month);
    const visits = data().appointments.filter((a) => a.status === 'completed' && monthOf(a.start) === month);
    return (e: StaffMember): PayFacts => {
      const days = Object.fromEntries(Object.entries(sheet?.days[e.id] ?? {}).filter(([d]) => d < DEMO_TODAY));
      const inScope: Partial<Record<PayScope, (a: Appointment) => boolean | undefined>> = {
        clinic: () => true,
        ...(e.position === 'doctor' && { own: (a: Appointment) => a.doctorId === e.id }),
        ...(e.position === 'assistant' && { assisted: assistedBy(e.id) }),
        ...((e.position === 'admin' || e.position === 'operator') && { booked: (a: Appointment) => a.createdBy === shortNameOf(e) }),
      };
      const each = <T>(pick: (test: (a: Appointment) => boolean | undefined) => T[]) => Object.fromEntries(Object.entries(inScope).map(([k, test]) => [k, pick(test)]));
      return {
        plan: sheet?.plan[e.id] ?? {},
        days,
        services: each((test) => rendered.filter((x) => test(x.visit)).map((x) => x.fact)),
        visits: each((test) => visits.filter(test).map((a) => ({ first: a.firstVisit }))),
        ...(e.position === 'doctor' && { kpi: metrics.of(e.id).values }),
        firstMonth: !workedBefore(e.id),
        labKop: adjustments.filter((x) => x.month === month && x.employeeId === e.id && x.kind === 'lab').reduce((n, x) => n + x.amountKop, 0),
      };
    };
  };

  /** Без схемы, но с работой в месяце — ошибка: иначе человека молча забудут в расчёте. */
  const calculate = (e: StaffMember, facts: PayFacts, scheme: PayScheme | null) => {
    if (!scheme) return { lines: [], issues: [{ level: 'error', text: `Схема оплаты не настроена: ${positionName(e)}.` }] as PayIssue[] };
    const r = calculatePay(scheme, facts);
    const other = Object.values(facts.days).some((c) => c.kind === 'work' && c.position !== e.position);
    if (other) r.issues.push({ level: 'warn', text: 'В табеле есть смены на другой должности. Весь месяц посчитан по нынешней.' });
    const usesLab = scheme.rules.some((x) => x.kind === 'percent' && x.minusLab);
    if (facts.labKop > 0 && !usesLab) r.issues.push({ level: 'warn', text: 'Затраты на лабораторию внесены, но схема их не вычитает.' });
    return r;
  };

  const rowsOf = (month: string): PayrollRow[] => {
    const facts = factsFor(month);
    return members()
      .map((e) => ({ e, f: facts(e) }))
      .filter(({ e, f }) => !e.dismissedAt || Object.keys(f.days).length > 0 || (f.services.own ?? []).length > 0 || adjustments.some((x) => x.month === month && x.employeeId === e.id))
      // Кому зарплата не начисляется, в расчёте нет, пока ему не внесли сумму вручную.
      .filter(({ e }) => !schemeOf(e, month).scheme?.unpaid || adjustments.some((x) => x.month === month && x.employeeId === e.id))
      .sort((a, b) => byPosition(a.e, b.e))
      .map(({ e, f }) => {
        const { scheme, personal } = schemeOf(e, month);
        const { lines, issues } = calculate(e, f, scheme);
        const own = adjustments.filter((x) => x.month === month && x.employeeId === e.id);
        const manual = own.reduce((n, x) => n + (x.kind === 'bonus' ? x.amountKop : x.kind === 'deduction' ? -x.amountKop : 0), 0);
        const totalKop = lines.reduce((n, l) => n + l.amountKop, 0) + manual;
        if (totalKop < 0) issues.push({ level: 'error', text: 'Итог меньше нуля: проверьте удержания, лабораторию и возвраты.' });
        const work = Object.values(f.days).filter((c) => c.kind === 'work');
        return {
          employeeId: e.id,
          name: shortNameOf(e),
          positionText: positionText(e),
          dismissedAt: e.dismissedAt,
          personal,
          scheme,
          workDays: work.length,
          workMin: work.reduce((n, c) => n + cellMinutes(c), 0),
          lines,
          issues,
          adjustments: own.map(({ month: _, ...x }) => x),
          totalKop,
        };
      });
  };

  const signedBefore = (c?: Closed) => c?.signs.some((x) => x.userKey === userKey()) ?? false;

  const viewOf = (month: string): PayrollView => {
    const done = closed.get(month);
    const rows = done?.rows ?? rowsOf(month);
    const next = PAY_STEPS[done?.signs.length ?? 0];
    const months: string[] = [];
    for (let m = thisMonth; m >= PAYROLL_START; m = shiftMonth(m, -1)) months.push(m);
    const blockers: string[] = [];
    if (!done) {
      if (month >= thisMonth) blockers.push('Месяц ещё не закончился.');
      if (!timesheets().some((t) => t.month === month)) blockers.push('Табель за месяц не утверждён.');
      const waiting = months.filter((m) => m < month && !isApproved(m)).at(-1);
      if (waiting) blockers.push(`Сначала нужно утвердить расчёт: ${monthName(waiting)}.`);
      const bad = rows.filter((r) => r.issues.some((i) => i.level === 'error'));
      if (bad.length > 0) blockers.push(`Есть ошибки в расчёте: ${bad.map((r) => r.name).join(', ')}.`);
    }
    return {
      month,
      months,
      status: !done ? 'open' : next ? 'review' : 'approved',
      steps: PAY_STEPS.map(({ key }, i) => ({ key, by: done?.signs[i]?.by, at: done?.signs[i]?.at })),
      next: next?.key,
      canSign: Boolean(next && can(next.permission)) && !signedBefore(done),
      samePerson: Boolean(next && can(next.permission)) && signedBefore(done),
      returned: done ? undefined : returns.get(month),
      partial: month === thisMonth,
      rows,
      totalKop: rows.reduce((n, r) => n + r.totalKop, 0),
      blockers,
      canReturn: Boolean(done) && (next ? true : can('payroll.approve') && !closed.has(shiftMonth(month, 1))),
    };
  };

  /** Должность штата или живой сотрудник; возвращает того, на ком проверяем правила. */
  const holderOf = (target: PayTarget): StaffMember => {
    const e = members().find((x) => employeeTarget(x.id) === target || positionTarget(x) === target);
    if (!e) throw new ApiError('NOT_FOUND', 'Такой должности или сотрудника нет.');
    return e;
  };
  const checkScheme = (scheme: PayScheme, e: StaffMember) => {
    const problem = schemeProblem(scheme, e.position);
    if (problem) throw invalid(problem);
  };

  const api: PayrollApi = {
    async paySchemes() {
      require('payroll.view');
      const working = members().filter((e) => !e.dismissedAt);
      const versions = (t: PayTarget) => [...(schemes.get(t) ?? [])].sort((a, b) => b.from.localeCompare(a.from));
      const positions = new Map<PayTarget, PaySchemeRow>();
      for (const e of [...working].sort(byPosition)) {
        const target = positionTarget(e);
        const row = positions.get(target) ?? { target, label: positionName(e), position: e.position, positionText: positionName(e), people: [], versions: versions(target) };
        if (!schemeOf(e, thisMonth).personal) row.people.push(shortNameOf(e));
        positions.set(target, row);
      }
      const personal = working
        .filter((e) => schemes.has(employeeTarget(e.id)))
        .map((e): PaySchemeRow => ({ target: employeeTarget(e.id), label: shortNameOf(e), position: e.position, positionText: positionText(e), people: [shortNameOf(e)], versions: versions(employeeTarget(e.id)) }));
      const employees = [...working].sort(byPosition).map((e) => ({ id: e.id, name: shortNameOf(e), position: e.position, positionText: positionText(e), base: positionTarget(e) }));
      return delay(structuredClone({ positions: [...positions.values()], personal, employees, month: thisMonth, firstOpenMonth: firstOpenMonth() }));
    },

    async setPayScheme({ target, from, scheme }) {
      require('payroll.manage');
      const e = holderOf(target);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(from)) throw invalid('Выберите месяц, с которого действует схема.');
      if (from < firstOpenMonth()) throw new ApiError('PAYROLL_CLOSED', `Расчёт за этот месяц на проверке или утверждён. Схему можно изменить с ${monthStartText(firstOpenMonth())}.`);
      if (scheme) checkScheme(scheme, e);
      else if (!target.startsWith('employee:') || !schemes.has(target)) throw invalid('Отменить можно только личные условия.');
      const list = (schemes.get(target) ?? []).filter((v) => v.from !== from);
      schemes.set(target, [...list, { from, scheme: structuredClone(scheme), who: who() }]);
      audit('payroll.scheme', `${target.startsWith('employee:') ? shortNameOf(e) : positionName(e)}: ${scheme ? 'новая схема' : 'личные условия отменены'}, с ${monthStartText(from)}`);
      return delay(undefined);
    },

    async previewPayScheme({ target, scheme, month }) {
      require('payroll.manage');
      checkMonth(month);
      checkScheme(scheme, holderOf(target));
      const facts = factsFor(month);
      const rows = members()
        .filter((e) => !e.dismissedAt && (employeeTarget(e.id) === target || (positionTarget(e) === target && !schemeOf(e, month).personal)))
        .map((e) => {
          const f = facts(e);
          const now = schemeOf(e, month).scheme;
          const total = (s: PayScheme) => calculate(e, f, s).lines.reduce((n, l) => n + l.amountKop, 0);
          return { name: shortNameOf(e), currentKop: now && total(now), nextKop: total(scheme), ...calculate(e, f, scheme) };
        });
      return delay(structuredClone(rows));
    },

    async payroll(month) {
      require('payroll.view');
      checkMonth(month);
      return delay(structuredClone(viewOf(month)));
    },

    async exportPayroll(month) {
      require('payroll.view');
      checkMonth(month);
      const view = viewOf(month);
      const draft = view.status !== 'approved';
      // Зарплаты людей уходят из системы файлом, поэтому факт пишется в журнал.
      audit('payroll.exported', `${monthName(month)}${draft ? ', черновик' : ''}`);
      return delay({ fileName: `Зарплата, ${monthName(month)}${draft ? ', черновик' : ''}.xlsx`, file: reportToXlsx(payrollSheet(view)) });
    },

    async addPayAdjustment({ month, employeeId, kind, amountKop, comment }) {
      require('payroll.manage');
      checkMonth(month);
      assertOpen(month);
      const row = rowsOf(month).find((r) => r.employeeId === employeeId);
      if (!row) throw new ApiError('NOT_FOUND', 'Сотрудника нет в расчёте за этот месяц.');
      if (!(kind in ADJUSTMENTS)) throw invalid('Выберите, что внести.');
      if (!Number.isInteger(amountKop) || amountKop <= 0) throw invalid('Укажите сумму больше нуля.');
      if (!comment.trim()) throw invalid('Напишите основание.');
      adjustments.push({ id: nextId('pa'), month, employeeId, kind, amountKop, comment: comment.trim(), who: who() });
      audit('payroll.adjustment', `${row.name}, ${monthName(month)}: ${ADJUSTMENTS[kind].toLowerCase()}`);
      return delay(undefined);
    },

    async removePayAdjustment(month, id) {
      require('payroll.manage');
      assertOpen(month);
      const i = adjustments.findIndex((x) => x.id === id && x.month === month);
      if (i < 0) throw new ApiError('NOT_FOUND', 'Запись не найдена.');
      const [x] = adjustments.splice(i, 1);
      audit('payroll.adjustment_removed', `${monthName(month)}: ${ADJUSTMENTS[x.kind].toLowerCase()}, ${x.comment}`);
      return delay(undefined);
    },

    async signPayroll(month, expectedTotalKop) {
      require('payroll.view');
      checkMonth(month);
      const v = viewOf(month);
      const step = PAY_STEPS.find((x) => x.key === v.next);
      if (!step) throw new ApiError('PAYROLL_CLOSED', 'Расчёт уже утверждён.');
      require(step.permission);
      if (v.samePerson) throw new ApiError('SAME_PERSON', 'Вы уже подтвердили этот расчёт. Следующую проверку должен сделать другой человек.');
      if (v.blockers.length > 0) throw new ApiError('PAYROLL_BLOCKED', v.blockers.join(' '));
      if (v.totalKop !== expectedTotalKop) throw new ApiError('TOTAL_CHANGED', 'Данные изменились, пока вы проверяли расчёт. Посмотрите новые суммы и подтвердите ещё раз.');
      const sign = { by: who(), userKey: userKey(), at: DEMO_NOW };
      const sheet = closed.get(month);
      if (sheet) sheet.signs.push(sign);
      else {
        // Суммы закрываются уже здесь: все трое должны проверить одни и те же цифры.
        const counted = new Map(data().rendered.filter((r) => monthOf(r.renderedAt) <= month).map((r) => [r.id, { paidKop: r.paidKop, renderedKop: amountOf(r) }]));
        closed.set(month, { signs: [sign], rows: structuredClone(v.rows), counted });
        returns.delete(month);
      }
      audit('payroll.sign', `${monthName(month)}: ${step.label.toLowerCase()}`);
      return delay(undefined);
    },

    async returnPayroll(month, reason) {
      require('payroll.view');
      const sheet = closed.get(month);
      if (!sheet) throw new ApiError('INVALID_STATUS', 'Расчёт ещё не отправлен на проверку.');
      if (isApproved(month)) {
        require('payroll.approve');
        if (closed.has(shiftMonth(month, 1))) throw new ApiError('INVALID_STATUS', `Уже отправлен следующий месяц: ${monthName(shiftMonth(month, 1))}. Сначала верните его.`);
      }
      if (!reason.trim()) throw invalid('Укажите причину.');
      closed.delete(month);
      returns.set(month, { by: who(), at: DEMO_NOW, reason: reason.trim() });
      audit('payroll.return', `${monthName(month)}, подтвердили: ${sheet.signs.map((x) => x.by).join(', ')}. ${reason.trim()}`);
      return delay(undefined);
    },
  };

  return { api, isClosed: (month: string) => closed.has(month) };
}
