import { discountOf, planPayment, takeFrom, type Tender } from '../../domain/fiscal';
import { amountOf } from '../../domain/appointment';
import { hideEmail } from '../../domain/masks';
import { formatKop } from '../../domain/money';
import { clinicParts, formatDate } from '../../domain/time';
import { KIOSK_REGISTER, KIOSK_REGISTER_NAME, type Appointment, type CashShift, type ClinicStatus, type DiscountPreset, type FiscalAttribute, type Patient, type PaymentMethod, type Permission, type Receipt, type RenderedService } from '../../domain/types';
import { ApiError, type AppointmentView, type BillingApi, type DiscountRequest, type MethodSums, type PayInput, type PaymentContext, type PaymentLine, type Refundable } from '../contract';
import * as fx from './fixtures';
import { createKioskPay, type KioskBillItem } from './kioskPay';

/** Чек помнит свою смену, а смена — свою кассу. */
export type MockReceipt = Receipt & { shift: number };

interface Ctx {
  can: (p: Permission) => boolean;
  require: (p: Permission) => void;
  audit: (action: string, details: string) => void;
  kioskAudit: (action: string, details: string) => void;
  delay: <T>(v: T) => Promise<T>;
  nextId: (prefix: string) => string;
  who: () => string;
  db: { appointments: Appointment[]; rendered: RenderedService[]; receipts: MockReceipt[]; status: ClinicStatus };
  cashShifts: CashShift[];
  /** Скидки демо-истории. */
  discounts: DiscountEntry[];
  patientById: (id: string) => Patient;
  apptById: (id: string) => Appointment;
  view: (a: Appointment) => AppointmentView;
  employeeName: (id: string) => string;
  roomName: (id: string) => string;
  initials: (p: Patient) => string;
  debtOf: (patientId: string, exceptAppointmentId?: string) => number;
  servicesPaid: (a: Appointment) => void;
}

/** Скидка на одну услугу. В начислении она слита с возвратами, поэтому отчёт по скидкам берёт её отсюда. */
export interface DiscountEntry {
  renderedServiceId: string;
  /** Название типовой скидки или «Разовая скидка». */
  name: string;
  amountKop: number;
  by: string;
  /** Только у разовой: кто согласовал и почему. */
  approvedBy?: string;
  reason?: string;
}

/** Проведённая оплата: сколько по ней ещё можно вернуть, по услугам и по способам. */
interface Payment {
  id: string;
  at: string;
  kind: 'payment' | 'advance';
  patientId: string;
  lines: { renderedServiceId?: string; name: string; leftKop: number; attribute: FiscalAttribute }[];
  tenders: Tender[];
}
type Request = DiscountRequest & { status: 'pending' | 'approved' | 'declined'; decidedBy?: string };

const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((n, x) => n + f(x), 0);
const clone = <T>(x: T): T => structuredClone(x);
const dueOf = (r: RenderedService) => amountOf(r) - r.paidKop;
const isToday = (iso: string) => clinicParts(iso).date === fx.DEMO_TODAY;
const noSums = (): MethodSums => ({ cash: 0, card: 0, sbp: 0 });
const invalid = (message: string) => new ApiError('VALIDATION', message);
const changed = (message: string) => new ApiError('DUE_CHANGED', message);

/**
 * Демо-сервер кассы (КСС). Правила те же, что в backend/src/modules/billing:
 * деньги только в открытую смену, повтор с тем же ключом не проводит операцию дважды,
 * а с новым ключом сумма на экране уже не совпадёт с остатком.
 */
export function createBillingMock(ctx: Ctx) {
  const { db, cashShifts, require, audit, delay, nextId, who } = ctx;
  const presets: DiscountPreset[] = clone(fx.discountPresets);
  const requests: Request[] = [];
  const discounts: DiscountEntry[] = clone(ctx.discounts);
  const operations = new Map<string, { input: string; receipts: MockReceipt[] }>();
  const payments: Payment[] = db.receipts.filter((r) => r.tenders.length > 0).flatMap(fromHistory);

  /** Чеки демо-истории не помнят свою услугу: находим её по пациенту и названию. */
  function fromHistory(r: MockReceipt): Payment[] {
    const lines = r.lines.flatMap((l) => {
      const s = db.rendered.find((x) => x.patientId === r.patientId && x.name === l.name && x.paidKop >= l.paidKop && x.renderedAt <= r.createdAt);
      return s ? [{ renderedServiceId: s.id, name: l.name, leftKop: l.paidKop, attribute: l.attribute }] : [];
    });
    return lines.length === r.lines.length ? [{ id: `pay-${r.id}`, at: r.createdAt, kind: 'payment', patientId: r.patientId, lines, tenders: r.tenders.map((t) => ({ kind: t.method, amountKop: t.amountKop })) }] : [];
  }

  // Касса в каждом кабинете со своей сменой. db.status показывает выбранную, остальные ждут здесь.
  const registers = fx.rooms.map((r, i) => ({ roomId: r.id, name: r.name, cashShift: i === 0 ? db.status.cashShift : null, fiscalOnline: i === 0 ? db.status.fiscalOnline : true }));
  let register = registers[0]!;
  const chooseRegister = (roomId: string) => {
    const next = registers.find((r) => r.roomId === roomId);
    if (!next) throw new ApiError('NOT_FOUND', 'Кассы в этом кабинете нет.');
    Object.assign(register, { cashShift: db.status.cashShift, fiscalOnline: db.status.fiscalOnline });
    register = next;
    Object.assign(db.status, { cashShift: next.cashShift, fiscalOnline: next.fiscalOnline });
  };

  const openShift = () => {
    if (!db.status.cashShift) throw new ApiError('CASH_SHIFT_CLOSED', 'Кассовая смена закрыта. Откройте её в разделе «Касса».');
    return db.status.cashShift.number;
  };
  /** Смену киоска открывает первая оплата. */
  const kioskShift = () => {
    const open = cashShifts.find((x) => x.registerId === KIOSK_REGISTER && !x.closedAt);
    if (open) return open.number;
    const number = cashShifts.at(-1)!.number + 1;
    cashShifts.push({ number, registerId: KIOSK_REGISTER, roomName: KIOSK_REGISTER_NAME, openedAt: fx.DEMO_NOW, cashier: 'Киоск' });
    return number;
  };
  const replay = (key: string, input: object) => {
    const done = operations.get(key);
    if (done && done.input !== JSON.stringify(input)) throw new ApiError('IDEMPOTENCY_MISMATCH', 'Эта операция уже проведена с другими данными. Обновите экран и проверьте чеки пациента.');
    return done && clone(done.receipts);
  };
  const receipt = (patientId: string, lines: Receipt['lines'], tenders: Tender[], refund = false, kiosk = false): MockReceipt => {
    const r: MockReceipt = {
      id: nextId('rc'),
      number: String(db.receipts.length + 1).padStart(4, '0'),
      createdAt: fx.DEMO_NOW,
      patientId,
      refund,
      lines: lines.map(({ name, amountKop, paidKop, attribute }) => ({ name, amountKop, paidKop, attribute })),
      tenders: tenders.filter((t) => t.kind !== 'advance').map((t) => ({ method: t.kind as PaymentMethod, amountKop: t.amountKop })),
      advanceKop: sum(tenders.filter((t) => t.kind === 'advance'), (t) => t.amountKop),
      status: (kiosk ? !kioskPay.receiptLost() : db.status.fiscalOnline) ? 'done' : 'needs_correction',
      shift: kiosk ? kioskShift() : openShift(),
    };
    db.receipts.push(r);
    return r;
  };
  const finish = (key: string, input: object, receipts: MockReceipt[]) => {
    operations.set(key, { input: JSON.stringify(input), receipts });
    return delay(clone(receipts));
  };

  const freshOf = (appointmentId: string) => db.rendered.filter((r) => r.appointmentId === appointmentId && !r.creditedAt && dueOf(r) > 0);
  const queue = () =>
    db.appointments
      .filter((a) => a.status === 'completed' && isToday(a.closedAt ?? a.end))
      .map((a) => ({ a, due: sum(freshOf(a.id), dueOf) }))
      .filter((x) => x.due > 0);
  type Line = PaymentLine & { plainName: string };
  const debtLines = (patientId: string, exceptId?: string): Line[] =>
    db.rendered
      .filter((r) => r.patientId === patientId && dueOf(r) > 0 && (r.creditedAt || (r.appointmentId !== exceptId && !isToday(r.renderedAt))))
      .map((r) => ({ renderedServiceId: r.id, plainName: r.name, name: `Долг: ${r.name}`, tooth: r.tooth, sourceNote: `Оказано ${formatDate(r.renderedAt)}, переведено в кредит`, dueKop: dueOf(r), today: false }));
  const visitLines = (a: Appointment): Line[] =>
    freshOf(a.id).map((r) => ({ renderedServiceId: r.id, plainName: r.name, name: r.name, tooth: r.tooth, sourceNote: r.sourceNote, dueKop: dueOf(r), today: true }));
  const linesOf = (a: Appointment): Line[] => [
    ...visitLines(a),
    ...debtLines(a.patientId, a.id),
  ];
  const discountBy = (id: string, appointmentId: string) => {
    const preset = presets.find((x) => x.id === id && x.active);
    const request = requests.find((x) => x.id === id && x.appointmentId === appointmentId && x.status === 'approved');
    const d = preset ?? request;
    if (!d) throw new ApiError('DISCOUNT_NOT_ALLOWED', 'Эта скидка не действует или не согласована. Обновите экран.');
    return { percent: d.percent, maxKop: preset?.maxKop, name: preset?.name ?? 'Разовая скидка', approvedBy: preset ? undefined : request?.decidedBy, reason: preset ? undefined : request?.reason };
  };
  const leftOf = (p: Payment) => Math.min(sum(p.tenders, (t) => t.amountKop), p.kind === 'advance' ? ctx.patientById(p.patientId).advanceKop : Number.MAX_SAFE_INTEGER);
  const refundableOf = (p: Payment): Refundable => {
    const leftKop = leftOf(p);
    const lines = p.lines.filter((l) => l.leftKop > 0).map(({ renderedServiceId, name, leftKop: left }) => ({ renderedServiceId, name, leftKop: Math.min(left, leftKop) }));
    return { paymentId: p.id, at: p.at, kind: p.kind, leftKop, lines: leftKop > 0 ? lines : [], tenders: takeFrom(p.tenders)(sum(p.tenders, (t) => t.amountKop)) };
  };
  const shiftSums = (number: number, ok: (r: MockReceipt) => boolean) => {
    const sums = noSums();
    for (const r of db.receipts) if (r.shift === number && ok(r)) for (const t of r.tenders) sums[t.method] += t.amountKop;
    return sums;
  };

  const held = new Set<string>();
  const cashWanted = new Set<string>();
  const notHeld = (appointmentId: string) => {
    if (held.has(appointmentId)) throw new ApiError('KIOSK_PAYING', 'Этот приём оплачивают в киоске. Дождитесь ответа банка. Если банк не ответил, проверьте оплату в разделе «Касса».');
  };

  /** Одна оплата для кассы клиники и для киоска: правила общие, смена и касса разные. Долг вместе с визитом берёт только киоск. */
  const takePayment = (input: Omit<PayInput, 'idempotencyKey'>, kiosk = false): MockReceipt[] => {
    const a = ctx.apptById(input.appointmentId);
    const p = ctx.patientById(a.patientId);
    if (a.status !== 'completed' && (kiosk || a.status !== 'in_chair')) throw new ApiError('INVALID_STATUS', 'Оплату принимают во время приёма или после него. До приёма деньги можно внести авансом.');
    if (!kiosk) {
      openShift();
      notHeld(a.id);
    }
    const lines = kiosk ? linesOf(a) : visitLines(a);
    const due = sum(lines, (l) => l.dueKop);
    if (due !== input.expectedDueKop) throw changed(`Сумма к оплате изменилась: сейчас ${formatKop(due)}. Возможно, оплата уже прошла. Проверьте чеки пациента, прежде чем проводить карту.`);
    if (due === 0) throw new ApiError('NOTHING_DUE', 'Платить нечего: визит оплачен.');

    const visit = lines.filter((l) => l.today);
    const discount = input.discountId ? discountBy(input.discountId, a.id) : undefined;
    const cuts = discount ? discountOf(visit.map((l) => l.dueKop), discount.percent, discount.maxKop) : [];
    const cutOf = new Map(visit.map((l, i) => [l.renderedServiceId, cuts[i] ?? 0]));
    const plan = planPayment(lines.map((l) => ({ id: l.renderedServiceId, name: l.plainName, today: l.today, dueKop: l.dueKop - (cutOf.get(l.renderedServiceId) ?? 0) })), input.tenders);
    if (plan.overpayKop > 0) throw new ApiError('OVERPAY', 'Сумма больше, чем нужно за услуги. Излишек оформите авансом. Аванс зачитывается только в услуги этого визита.');
    if (!kiosk && plan.creditKop > 0) throw new ApiError('UNDERPAY', `Визит оплачивают целиком: не хватает ${formatKop(plan.creditKop)}. Если пациент платит не всё, переведите визит в долг в разделе «Касса».`);
    const advance = sum(input.tenders.filter((t) => t.kind === 'advance'), (t) => t.amountKop);
    if (advance > p.advanceKop) throw changed('На счёте пациента меньше аванса, чем на экране. Обновите экран.');

    const paid: Payment['lines'] = [];
    for (const l of plan.receipts.flatMap((r) => r.lines)) {
      const s = db.rendered.find((x) => x.id === l.id)!;
      s.discountKop = (s.discountKop ?? 0) + (cutOf.get(l.id) ?? 0);
      if (discount && cutOf.get(l.id)) discounts.push({ renderedServiceId: l.id, name: discount.name, amountKop: cutOf.get(l.id)!, by: kiosk ? 'Киоск' : who(), approvedBy: discount.approvedBy, reason: discount.reason });
      s.paidKop += l.paidKop;
      if (l.creditKop > 0) s.creditedAt = fx.DEMO_NOW;
      if (l.paidKop > 0) paid.push({ renderedServiceId: l.id, name: l.name, leftKop: l.paidKop, attribute: l.attribute });
    }
    p.advanceKop -= advance;
    payments.push({ id: nextId('pay'), at: fx.DEMO_NOW, kind: 'payment', patientId: p.id, lines: paid, tenders: clone(input.tenders) });
    (kiosk ? ctx.kioskAudit : audit)('payment', `оплата ${formatKop(sum(input.tenders, (t) => t.amountKop))}${discount ? `, скидка ${discount.percent} %` : ''}`);
    // Пациент в киоске обещал отдать наличными и долг: до погашения он остаётся в очереди.
    if (kiosk || debtLines(p.id, a.id).length === 0) cashWanted.delete(a.id);
    if (!kiosk) ctx.servicesPaid(a);
    return plan.receipts.map((r) => receipt(p.id, r.lines, r.tenders, false, kiosk));
  };

  /** Старый долг без визита сегодня: в очередь попадает, только если пациент в киоске выбрал наличные. */
  const debtors = () => db.appointments.filter((a) => cashWanted.has(a.id) && freshOf(a.id).length === 0 && linesOf(a).length > 0).map((a) => ({ a, due: 0 }));
  const itemsOf = (patientId: string): KioskBillItem[] => {
    const items: KioskBillItem[] = queue()
      .filter(({ a }) => a.patientId === patientId)
      .map(({ a, due }) => {
        const d = requests.filter((x) => x.appointmentId === a.id).at(-1);
        const approved = d?.status === 'approved' ? d : undefined;
        const discountKop = approved ? sum(discountOf(freshOf(a.id).map(dueOf), approved.percent), (x) => x) : 0;
        return { appointmentId: a.id, visitKop: due, discountKop, discountId: approved?.id, discountPending: d?.status === 'pending', debtKop: 0 };
      });
    const last = items.at(-1)?.appointmentId ?? db.appointments.filter((a) => a.patientId === patientId && a.status === 'completed').sort((x, y) => x.start.localeCompare(y.start)).at(-1)?.id;
    if (!last) return [];
    const debtKop = sum(linesOf(ctx.apptById(last)).filter((l) => !l.today), (l) => l.dueKop);
    if (items.length > 0) items.at(-1)!.debtKop = debtKop;
    else if (debtKop > 0) items.push({ appointmentId: last, visitKop: 0, discountKop: 0, discountPending: false, debtKop });
    return items;
  };
  const kioskPay = createKioskPay({
    itemsOf,
    charge: ({ appointmentId, discountId }, tenders) => void takePayment({ appointmentId, discountId, tenders, expectedDueKop: sum(linesOf(ctx.apptById(appointmentId)), (l) => l.dueKop) }, true),
    held,
    cashWanted,
    patientById: ctx.patientById,
    initials: ctx.initials,
    nextId,
    audit: ctx.kioskAudit,
  });

  const api: BillingApi = {
    async clinicStatus() {
      return delay({
        ...clone(db.status),
        registers: registers.map((r) => ({ roomId: r.roomId, name: r.name, current: r === register, open: Boolean(r === register ? db.status.cashShift : r.cashShift) })),
      });
    },

    async toPay() {
      require('payment.create');
      return delay(
        [...queue(), ...debtors()]
          .map(({ a, due }) => ({
            appointmentId: a.id,
            patientId: a.patientId,
            patientName: ctx.initials(ctx.patientById(a.patientId)),
            doctorName: ctx.employeeName(a.doctorId),
            roomName: ctx.roomName(a.roomId),
            roomId: a.roomId,
            closedAt: a.closedAt ?? a.end,
            visitDueKop: due,
            debtKop: sum(linesOf(a).filter((l) => !l.today), (l) => l.dueKop),
            kiosk: held.has(a.id) ? ('paying' as const) : cashWanted.has(a.id) ? ('cash' as const) : undefined,
          }))
          .sort((x, y) => x.closedAt.localeCompare(y.closedAt)),
      );
    },

    async paymentContext(appointmentId) {
      require('payment.create');
      const a = ctx.apptById(appointmentId);
      const p = ctx.patientById(a.patientId);
      const d = requests.filter((x) => x.appointmentId === a.id).at(-1);
      const result: PaymentContext = {
        appointment: ctx.view(a),
        doctorName: ctx.employeeName(a.doctorId),
        lines: visitLines(a).map(({ plainName: _, ...l }) => l),
        advanceKop: p.advanceKop,
        patientEmail: p.email && (ctx.can('patient.contacts.view') ? p.email : hideEmail(p.email)),
        cashWanted: cashWanted.has(a.id),
        discountRequest: d && { id: d.id, percent: d.percent, status: d.status, decidedBy: d.decidedBy },
      };
      return delay(result);
    },

    async pay({ idempotencyKey, ...input }) {
      require('payment.create');
      const done = replay(idempotencyKey, input);
      if (done) return delay(done);
      return finish(idempotencyKey, input, takePayment(input));
    },

    async creditVisit(appointmentId) {
      require('payment.create');
      const a = ctx.apptById(appointmentId);
      if (a.status !== 'completed') throw new ApiError('INVALID_STATUS', 'Перевести в долг можно только закрытый приём.');
      const lines = freshOf(a.id);
      if (lines.length === 0) {
        const done = operations.get(`credit-${a.id}`);
        if (done) return delay(clone(done.receipts[0]));
        throw new ApiError('NOTHING_DUE', 'Переводить в долг нечего: визит оплачен.');
      }
      openShift();
      notHeld(a.id);
      const r = receipt(a.patientId, lines.map((x) => ({ name: x.name, amountKop: dueOf(x), paidKop: 0, attribute: 'Передача в кредит' })), []);
      for (const x of lines) x.creditedAt = fx.DEMO_NOW;
      return (await finish(`credit-${a.id}`, {}, [r]))[0];
    },

    async payDebt({ idempotencyKey, ...input }) {
      require('payment.create');
      const done = replay(idempotencyKey, input);
      if (done) return delay(done);
      openShift();
      const p = ctx.patientById(input.patientId);
      const visits = db.appointments.filter((a) => a.patientId === p.id);
      visits.forEach((a) => notHeld(a.id));
      const lines = debtLines(p.id);
      const due = sum(lines, (l) => l.dueKop);
      if (due !== input.expectedDebtKop) throw changed(`Долг изменился: сейчас ${formatKop(due)}. Возможно, оплата уже прошла. Проверьте чеки пациента.`);
      if (due === 0) throw new ApiError('NOTHING_DUE', 'Долга нет.');
      const plan = planPayment(lines.map((l) => ({ id: l.renderedServiceId, name: l.plainName, today: false, dueKop: l.dueKop })), input.tenders);
      if (plan.paidKop <= 0) throw invalid('Укажите сумму.');
      if (plan.overpayKop > 0) throw new ApiError('OVERPAY', 'Сумма больше долга. Излишек оформите авансом.');
      const paid = plan.receipts.flatMap((r) => r.lines);
      for (const l of paid) db.rendered.find((x) => x.id === l.id)!.paidKop += l.paidKop;
      payments.push({ id: nextId('pay'), at: fx.DEMO_NOW, kind: 'payment', patientId: p.id, lines: paid.map((l) => ({ renderedServiceId: l.id, name: l.name, leftKop: l.paidKop, attribute: l.attribute })), tenders: clone(input.tenders) });
      audit('payment', `погашение долга ${formatKop(plan.paidKop)}`);
      visits.forEach((a) => cashWanted.delete(a.id));
      return finish(idempotencyKey, input, plan.receipts.map((r) => receipt(p.id, r.lines, r.tenders)));
    },

    async payAdvance({ idempotencyKey, ...input }) {
      require('payment.create');
      const done = replay(idempotencyKey, input);
      if (done) return delay(done);
      const p = ctx.patientById(input.patientId);
      openShift();
      const total = sum(input.tenders, (t) => t.amountKop);
      if (total <= 0) throw invalid('Укажите сумму аванса.');
      if (p.advanceKop !== input.expectedAdvanceKop) throw changed(`Аванс пациента изменился: сейчас ${formatKop(p.advanceKop)}. Возможно, эта операция уже прошла. Проверьте чеки пациента.`);
      p.advanceKop += total;
      payments.push({ id: nextId('pay'), at: fx.DEMO_NOW, kind: 'advance', patientId: p.id, lines: [{ name: 'Аванс', leftKop: total, attribute: 'Аванс' }], tenders: clone(input.tenders) });
      audit('payment', `аванс ${formatKop(total)}`);
      return finish(idempotencyKey, input, [receipt(p.id, [{ name: 'Аванс', amountKop: total, paidKop: total, attribute: 'Аванс' }], input.tenders)]);
    },

    async refundable(patientId) {
      require('refund.create');
      return delay(payments.filter((p) => p.patientId === patientId && leftOf(p) > 0).sort((a, b) => b.at.localeCompare(a.at)).map(refundableOf));
    },

    async refund({ idempotencyKey, ...input }) {
      require('refund.create');
      const done = replay(idempotencyKey, input);
      if (done) return delay(done);
      const reason = input.reason.trim();
      if (!reason) throw invalid('Укажите причину.');
      const source = payments.find((x) => x.id === input.paymentId);
      if (!source) throw new ApiError('NOT_FOUND', 'Оплата не найдена.');
      openShift();
      const left = refundableOf(source);
      if (left.leftKop !== input.expectedLeftKop) throw changed(`К возврату по этой оплате осталось ${formatKop(left.leftKop)}. Возможно, возврат уже прошёл. Проверьте чеки пациента.`);
      const total = sum(input.lines, (l) => l.amountKop);
      if (total <= 0) throw invalid('Укажите, что возвращаем.');
      const lines = input.lines.map((l) => {
        const of = left.lines.find((x) => x.renderedServiceId === l.renderedServiceId);
        if (!of) throw invalid('Этой услуги нет в выбранной оплате.');
        if (l.amountKop > of.leftKop) throw new ApiError('OVER_REFUND', `${of.name}: вернуть можно не больше ${formatKop(of.leftKop)}.`);
        return { ...l, line: source.lines.find((x) => x.renderedServiceId === l.renderedServiceId)! };
      });
      const tenders = takeFrom(source.tenders)(total);

      const p = ctx.patientById(source.patientId);
      for (const { line, amountKop } of lines) {
        line.leftKop -= amountKop;
        const s = db.rendered.find((x) => x.id === line.renderedServiceId);
        if (!s) continue;
        // Цена снижается на сумму возврата, поэтому новый долг не появляется.
        s.paidKop -= amountKop;
        s.discountKop = (s.discountKop ?? 0) + amountKop;
      }
      for (const t of tenders) source.tenders.find((x) => x.kind === t.kind)!.amountKop -= t.amountKop;
      if (source.kind === 'advance') p.advanceKop -= total;
      else p.advanceKop += sum(tenders.filter((t) => t.kind === 'advance'), (t) => t.amountKop);
      audit('refund', `возврат ${formatKop(total)}: ${reason}`);
      const attribute = (was: FiscalAttribute): FiscalAttribute => (was.includes('кредит') && was !== 'Оплата кредита' ? 'Полный расчёт' : was);
      return finish(idempotencyKey, input, [receipt(p.id, lines.map(({ line, amountKop }) => ({ name: line.name, amountKop, paidKop: amountKop, attribute: attribute(line.attribute) })), tenders, true)]);
    },

    async receiptsOf(patientId) {
      require('patient.card.view');
      return delay(clone(db.receipts.filter((r) => r.patientId === patientId).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.number.localeCompare(a.number))));
    },

    // -------------------------------------------------------------- смена

    async selectRegister(roomId) {
      require('payment.create');
      chooseRegister(roomId);
      return delay(undefined);
    },

    async openCashShift() {
      require('payment.create');
      if (db.status.cashShift) throw new ApiError('CASH_SHIFT_OPEN', 'Смена уже открыта. Обновите экран.');
      const shift = { number: cashShifts.at(-1)!.number + 1, openedAt: fx.DEMO_NOW, cashier: who(), registerId: register.roomId, roomName: register.name };
      cashShifts.push(shift);
      db.status.cashShift = { number: shift.number, openedAt: shift.openedAt, cashier: shift.cashier, open: true, expired: false };
      audit('cash_shift', `кассовая смена № ${shift.number} открыта`);
      return delay(undefined);
    },

    async closeCashShift(number) {
      require('payment.create');
      const shift = db.status.cashShift;
      if (shift?.number !== number) throw new ApiError('CASH_SHIFT_CLOSED', `Смена № ${number} уже закрыта. Обновите экран.`);
      const waiting = queue().filter(({ a }) => a.roomId === register.roomId).length;
      if (waiting > 0) throw new ApiError('TO_PAY_NOT_EMPTY', `В очереди «К оплате» этой кассы пациентов: ${waiting}. Примите оплату или переведите визит в долг.`);
      const income = shiftSums(number, (r) => r.status === 'done' && !r.refund);
      const back = shiftSums(number, (r) => r.status === 'done' && Boolean(r.refund));
      Object.assign(cashShifts.find((x) => x.number === number)!, { closedAt: fx.DEMO_NOW, zReport: { cash: income.cash - back.cash, card: income.card - back.card, sbp: income.sbp - back.sbp } });
      db.status.cashShift = null;
      audit('cash_shift', `кассовая смена № ${number} закрыта`);
      return delay(undefined);
    },

    async cashShiftTotals() {
      require('payment.create');
      const number = openShift();
      return delay({ number, received: shiftSums(number, (r) => !r.refund), refunded: shiftSums(number, (r) => Boolean(r.refund)) });
    },

    async cashDay(date) {
      require('payment.create');
      require('report.clinic.view');
      const own = cashShifts.filter((x) => clinicParts(x.openedAt).date === date);
      return delay({
        date,
        firstDate: clinicParts(cashShifts[0]!.openedAt).date,
        registers: [...registers.map((r) => ({ id: r.roomId, name: r.name })), { id: KIOSK_REGISTER, name: KIOSK_REGISTER_NAME }],
        shifts: own.map((x) => ({
          number: x.number,
          registerId: x.registerId,
          openedAt: x.openedAt,
          closedAt: x.closedAt,
          cashier: x.cashier,
          received: shiftSums(x.number, (r) => !r.refund),
          refunded: shiftSums(x.number, (r) => Boolean(r.refund)),
          zReport: x.zReport && { ...x.zReport },
          receipts: db.receipts
            .filter((r) => r.shift === x.number)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.number.localeCompare(b.number))
            .map((r) => ({
              id: r.id,
              number: r.number,
              at: r.createdAt,
              patientName: ctx.initials(ctx.patientById(r.patientId)),
              attribute: [...new Set(r.lines.map((l) => l.attribute))].join(', '),
              refund: Boolean(r.refund),
              cashKop: sum(r.tenders.filter((t) => t.method === 'cash'), (t) => t.amountKop),
              cashlessKop: sum(r.tenders.filter((t) => t.method !== 'cash'), (t) => t.amountKop),
              printed: r.status === 'done',
            })),
        })),
      });
    },

    async printXReport() {
      require('payment.create');
      openShift();
      if (!db.status.fiscalOnline) throw new ApiError('KKT_OFFLINE', 'Касса не на связи: X-отчёт печатает она. Итоги смены видны на экране.');
      return delay(undefined);
    },

    async fiscalProblems() {
      require('payment.create');
      return delay(
        db.receipts
          .filter((r) => r.status !== 'done')
          .map((r) => ({
            id: r.id,
            number: r.number,
            createdAt: r.createdAt,
            title: r.refund ? 'Возврат' : 'Приход',
            registerName: cashShifts.find((x) => x.number === r.shift)!.roomName,
            patientName: ctx.initials(ctx.patientById(r.patientId)),
            amountKop: sum(r.lines, (l) => l.amountKop),
            error: 'Касса была не на связи.',
            inProgress: false,
          })),
      );
    },

    async correctReceipt(id) {
      require('payment.create');
      const r = db.receipts.find((x) => x.id === id);
      if (!r) throw new ApiError('NOT_FOUND', 'Чек не найден.');
      if (r.status === 'done') throw new ApiError('INVALID_STATUS', 'Этот чек уже обработан. Обновите экран.');
      if (!db.status.fiscalOnline) throw new ApiError('KKT_OFFLINE', 'Касса не на связи. Включите её и повторите.');
      openShift();
      r.status = 'done';
      audit('receipt.correction', `чек коррекции к № ${r.number}`);
      return delay(undefined);
    },

    // -------------------------------------------------------------- скидки

    async addDiscountPreset({ name: raw, percent, maxKop }) {
      require('discount.approve');
      const name = raw.trim();
      if (!name) throw invalid('Укажите название.');
      if (!Number.isInteger(percent) || percent < 1 || percent > 99) throw invalid('Скидка: от 1 до 99 %.');
      if (presets.some((d) => d.name.toLowerCase() === name.toLowerCase())) throw invalid('Скидка с таким названием уже есть.');
      presets.push({ id: nextId('dp'), name, percent, maxKop, active: true });
      audit('discount_preset', `скидка «${name}», ${percent} %`);
      return delay(undefined);
    },

    async setDiscountPresetActive(id, active) {
      require('discount.approve');
      const d = presets.find((x) => x.id === id);
      if (!d) throw new ApiError('NOT_FOUND', 'Скидка не найдена.');
      d.active = active;
      return delay(undefined);
    },

    async requestDiscount(appointmentId, percent, raw) {
      require('payment.create');
      const a = ctx.apptById(appointmentId);
      const reason = raw.trim();
      if (!reason) throw invalid('Укажите причину.');
      if (!Number.isInteger(percent) || percent < 1 || percent > 50) throw invalid('Разовая скидка: от 1 до 50 %.');
      if (freshOf(a.id).length === 0) throw new ApiError('NOTHING_DUE', 'За этот визит скидывать нечего: он оплачен или переведён в долг.');
      const live = requests.find((x) => x.appointmentId === a.id && x.status !== 'declined');
      if (live) throw new ApiError('INVALID_STATUS', live.status === 'approved' ? 'Скидка на этот визит уже согласована.' : 'Запрос уже отправлен, управляющая ещё не ответила.');
      const id = nextId('dr');
      requests.push({ id, appointmentId: a.id, patientName: ctx.initials(ctx.patientById(a.patientId)), visitDueKop: 0, percent, reason, requestedBy: who(), requestedAt: fx.DEMO_NOW, status: 'pending' });
      audit('discount_request', `запрошена разовая скидка ${percent} %: ${reason}`);
      return delay({ requestId: id });
    },

    async discountRequests() {
      require('discount.approve');
      return delay(
        requests
          .filter((x) => x.status === 'pending')
          .map(({ status: _, decidedBy: __, ...x }) => ({ ...x, visitDueKop: sum(freshOf(x.appointmentId), dueOf) }))
          .filter((x) => x.visitDueKop > 0),
      );
    },

    async decideDiscount(id, approve) {
      require('discount.approve');
      const d = requests.find((x) => x.id === id);
      if (d?.status !== 'pending') throw new ApiError('INVALID_STATUS', 'Запрос уже решён. Обновите экран.');
      d.status = approve ? 'approved' : 'declined';
      d.decidedBy = who();
      audit('discount_request', `разовая скидка ${d.percent} % ${approve ? 'согласована' : 'отклонена'}`);
      return delay(undefined);
    },
  };

  return { api, kioskPay, presets: () => clone(presets), discounts: () => discounts };
}

