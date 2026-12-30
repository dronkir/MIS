import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { normalizePhone, rub, shortNameOf, staffNames } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import { type Actor, can } from '../auth/actor';
import { PatientReader, type PatientRow } from '../patients/patient-reader';
import type { TimelineEventDto } from '../patients/patients.dto';
import { PatientsService } from '../patients/patients.service';
import { TimelineSources } from '../patients/timeline-sources';
import { AppointmentsService } from '../schedule/appointments.service';
import type { ReceiptContent } from '../fiscal/atol';
import { FiscalService, receiptNumber } from '../fiscal/fiscal.service';
import { formatTeeth } from '../treatment/teeth';
import type { AdvanceDto, CreditDto, PayDto, PaymentContextDto, PaymentLineDto, ReceiptDto, RefundableDto, RefundDto, ToPayItemDto } from './billing.dto';
import { CashShiftsService } from './cash-shifts.service';
import { DiscountsService } from './discounts.service';
import { discountOf, type FiscalAttribute, type MoneyMethod, planPayment, takeFrom, type Tender, type TenderMethod } from './plan-payment';

const now = sql<Date>`now()`;
const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);

type Line = PaymentLineDto & { plainName: string };
interface Operation {
  kind: 'payment' | 'advance' | 'refund';
  patientId: string;
  shiftId: string;
  key: string;
  input: object;
  tenders: Tender[];
  appointmentId?: string;
  refundOf?: string;
  comment?: string;
}

/**
 * Деньги пациента (КСС-01…04, 06). Порядок блокировок: визит, пациент, смена, журнал действий.
 *
 * Вторую оплату после потерянного ответа не даёт провести двойная защита: повтор с тем же ключом
 * возвращает прежние чеки, а с новым ключом сумма на экране уже не совпадёт с остатком на сервере.
 */
@Injectable()
export class PaymentsService implements OnModuleInit {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly appointments: AppointmentsService,
    private readonly patientReader: PatientReader,
    private readonly patients: PatientsService,
    private readonly shifts: CashShiftsService,
    private readonly discounts: DiscountsService,
    private readonly fiscal: FiscalService,
    private readonly timeline: TimelineSources,
  ) {}

  onModuleInit(): void {
    this.timeline.add((actor, patientId) => this.events(actor, patientId));
  }

  // ---------------------------------------------------------------- чтение

  /** Закрытые приёмы, которые ждут кассира. Вчерашние не пропадают: без оплаты или чека «в кредит» смену не закрыть. */
  async toPay(actor: Actor): Promise<ToPayItemDto[]> {
    const rows = await this.db
      .selectFrom('appointment as a')
      .innerJoin('encounter as e', 'e.appointment_id', 'a.id')
      .innerJoin('rendered_service as r', 'r.encounter_id', 'e.id')
      .innerJoin('patient as p', 'p.id', 'a.patient_id')
      .innerJoin('employee as d', 'd.id', 'a.doctor_id')
      .innerJoin('room as m', 'm.id', 'a.room_id')
      .select(['a.id', 'a.patient_id', 'a.closed_at', 'm.id as room_id', 'm.name as room', 'p.last_name', 'p.first_name', 'p.middle_name', 'd.last_name as d_last', 'd.first_name as d_first', 'd.middle_name as d_middle'])
      .select([
        sql<number>`sum(r.total_kop - rendered_paid(r.id))::bigint`.as('due'),
        sql<number>`(SELECT coalesce(sum(x.total_kop - rendered_paid(x.id)), 0)::bigint FROM rendered_service x WHERE x.patient_id = a.patient_id AND x.cancelled_at IS NULL AND x.credited_at IS NOT NULL)`.as('debt'),
      ])
      .where('a.clinic_id', '=', actor.clinicId)
      .where('a.status', '=', 'completed')
      .where('r.cancelled_at', 'is', null)
      .where('r.credited_at', 'is', null)
      .groupBy(['a.id', 'p.id', 'd.id', 'm.id'])
      .having(sql<boolean>`sum(r.total_kop - rendered_paid(r.id)) > 0`)
      .orderBy('a.closed_at')
      .execute();
    return rows.map((r) => ({
      appointmentId: r.id,
      patientId: r.patient_id,
      patientName: shortNameOf(r),
      doctorName: shortNameOf({ last_name: r.d_last, first_name: r.d_first, middle_name: r.d_middle }),
      roomName: r.room,
      roomId: r.room_id,
      closedAt: r.closed_at!.toISOString(),
      visitDueKop: r.due,
      debtKop: r.debt,
    }));
  }

  async context(actor: Actor, appointmentId: string): Promise<PaymentContextDto> {
    const [appointment] = await this.appointments.views(actor, [appointmentId]);
    if (!appointment) throw notFound('Визит не найден.');
    const { patientId } = appointment;
    await this.patients.logView(actor, patientId);
    const [patient, brief, lines, doctor, discountRequest] = await Promise.all([
      this.patientReader.row(this.db, actor, patientId),
      this.patientReader.briefs(actor, [patientId]),
      this.lines(this.db, appointmentId, patientId),
      this.db.selectFrom('employee').select(['last_name', 'first_name', 'middle_name']).where('id', '=', appointment.doctorId).executeTakeFirstOrThrow(),
      this.discounts.ofVisit(appointmentId),
    ]);
    return {
      appointment,
      doctorName: shortNameOf(doctor),
      lines: lines.map(({ plainName: _, ...l }) => l),
      advanceKop: brief.get(patientId)!.advanceKop,
      patientEmail: patient.email ? (can(actor, 'patient.contacts.view') ? patient.email : hideEmail(patient.email)) : undefined,
      discountRequest,
    };
  }

  async receiptsOf(actor: Actor, patientId: string): Promise<ReceiptDto[]> {
    await this.patientReader.row(this.db, actor, patientId);
    await this.patients.logView(actor, patientId);
    return this.receipts(this.db, { patientId });
  }

  /** По каким оплатам ещё можно вернуть деньги и сколько. */
  async refundable(actor: Actor, patientId: string): Promise<RefundableDto[]> {
    await this.patientReader.row(this.db, actor, patientId);
    await this.patients.logView(actor, patientId);
    const payments = await this.db.selectFrom('payment').select('id').where('patient_id', '=', patientId).where('kind', 'in', ['payment', 'advance']).orderBy('created_at', 'desc').execute();
    const all: RefundableDto[] = [];
    for (const p of payments) all.push(await this.left(this.db, p.id));
    return all.filter((p) => p.leftKop > 0);
  }

  // ---------------------------------------------------------------- оплата

  /** КСС-01, КСС-04: услуги визита и старый долг; неоплаченный остаток визита уходит в кредит тем же чеком. */
  async pay(actor: Actor, key: string, input: PayDto): Promise<ReceiptDto[]> {
    return this.printed(
      await this.db.transaction().execute(async (trx) => {
        const visit = await this.appointments.lock(trx, actor, input.appointmentId);
        const patient = await this.patientReader.row(trx, actor, visit.patientId, true);
        const done = await this.replay(trx, actor, key, input);
        if (done) return done;
        if (visit.status !== 'completed') throw new ApiException('INVALID_STATUS', 'Оплату принимают после закрытия приёма. До него деньги можно внести авансом.');
        const shiftId = await this.shifts.current(trx, actor);

        const lines = await this.lines(trx, visit.id, patient.id);
        const due = sum(lines, (l) => l.dueKop);
        if (due !== input.expectedDueKop) throw changed(`Сумма к оплате изменилась: сейчас ${rub(due)}. Возможно, оплата уже прошла. Проверьте чеки пациента, прежде чем проводить карту.`);
        if (due === 0) throw new ApiException('NOTHING_DUE', 'Платить нечего: визит оплачен.');

        const visitLines = lines.filter((l) => l.today);
        const discount = input.discountId ? await this.discounts.resolve(trx, actor, input.discountId, visit.id) : undefined;
        const cuts = discount ? discountOf(visitLines.map((l) => l.dueKop), discount.percent, discount.maxKop) : [];
        const cutOf = new Map(visitLines.map((l, n) => [l.renderedServiceId, cuts[n] ?? 0]));

        const plan = planPayment(lines.map((l) => ({ id: l.renderedServiceId, name: l.plainName, today: l.today, dueKop: l.dueKop - (cutOf.get(l.renderedServiceId) ?? 0) })), input.tenders);
        if (plan.overpayKop > 0) throw new ApiException('OVERPAY', 'Сумма больше, чем нужно за услуги. Излишек оформите авансом. Аванс зачитывается только в услуги этого визита.');
        const advance = sum(input.tenders.filter((t) => t.kind === 'advance'), (t) => t.amountKop);
        if (advance > (await this.advanceOf(trx, patient.id))) throw changed('На счёте пациента меньше аванса, чем на экране. Обновите экран.');
        const eReceiptTo = eReceiptAddress(patient, input.eReceiptTo);

        if (discount) await this.lower(trx, patient.id, cutOf, discount.byUserId, discount.comment);
        const paymentId = await this.record(trx, actor, { kind: 'payment', patientId: patient.id, shiftId, key, input, tenders: input.tenders, appointmentId: visit.id });
        const planned = plan.receipts.flatMap((r) => r.lines);
        await this.allocate(trx, paymentId, planned.map((l) => ({ id: l.id, amountKop: l.paidKop })));
        await this.toCredit(trx, planned.filter((l) => l.creditKop > 0).map((l) => l.id));

        const ids: string[] = [];
        for (const r of plan.receipts) ids.push(await this.fiscal.receipt(trx, actor, { operation: 'sell', shiftId, patientId: patient.id, appointmentId: visit.id, paymentId, content: { title: r.title, lines: r.lines.map(contentLine), tenders: r.tenders, eReceiptTo } }));
        const total = sum(input.tenders, (t) => t.amountKop);
        const credit = sum(planned, (l) => l.creditKop);
        await this.log(trx, actor, paymentId, patient.id, `оплата ${rub(total)}${discount ? `, скидка ${discount.percent} % (${discount.comment})` : ''}${credit > 0 ? `, в долг ${rub(credit)}` : ''}`);
        return ids;
      }),
    );
  }

  /** «Ушёл, не заплатив»: чек «Передача в кредит» на весь визит. Повтор возвращает тот же чек. */
  async credit(actor: Actor, input: CreditDto): Promise<ReceiptDto> {
    const [receipt] = await this.printed(
      await this.db.transaction().execute(async (trx) => {
        const visit = await this.appointments.lock(trx, actor, input.appointmentId);
        const patient = await this.patientReader.row(trx, actor, visit.patientId, true);
        const lines = (await this.lines(trx, visit.id, patient.id)).filter((l) => l.today);
        if (lines.length === 0) {
          const last = await trx.selectFrom('fiscal_receipt').select('id').where('appointment_id', '=', visit.id).where('operation', '=', 'sell').where('payment_id', 'is', null).orderBy('seq', 'desc').limit(1).executeTakeFirst();
          if (last) return [last.id];
          throw new ApiException('NOTHING_DUE', 'Переводить в долг нечего: визит оплачен.');
        }
        const shiftId = await this.shifts.current(trx, actor);
        await this.toCredit(trx, lines.map((l) => l.renderedServiceId));
        const content: ReceiptContent = {
          title: 'Передача в кредит',
          lines: lines.map((l) => ({ id: l.renderedServiceId, name: l.plainName, amountKop: l.dueKop, paidKop: 0, attribute: 'Передача в кредит' })),
          tenders: [],
        };
        const id = await this.fiscal.receipt(trx, actor, { operation: 'sell', shiftId, patientId: patient.id, appointmentId: visit.id, content });
        await this.log(trx, actor, id, patient.id, `визит переведён в долг: ${rub(sum(lines, (l) => l.dueKop))}`);
        return [id];
      }),
    );
    return receipt!;
  }

  /** КСС-02: аванс без перечня услуг. */
  async advance(actor: Actor, key: string, input: AdvanceDto): Promise<ReceiptDto[]> {
    return this.printed(
      await this.db.transaction().execute(async (trx) => {
        const patient = await this.patientReader.row(trx, actor, input.patientId, true);
        const done = await this.replay(trx, actor, key, input);
        if (done) return done;
        const shiftId = await this.shifts.current(trx, actor);
        const before = await this.advanceOf(trx, patient.id);
        if (before !== input.expectedAdvanceKop) throw changed(`Аванс пациента изменился: сейчас ${rub(before)}. Возможно, эта операция уже прошла. Проверьте чеки пациента.`);
        const total = sum(input.tenders, (t) => t.amountKop);
        const paymentId = await this.record(trx, actor, { kind: 'advance', patientId: patient.id, shiftId, key, input, tenders: input.tenders });
        const content: ReceiptContent = { title: 'Аванс', lines: [{ name: 'Аванс', amountKop: total, paidKop: total, attribute: 'Аванс' }], tenders: takeFrom(input.tenders)(total) };
        const id = await this.fiscal.receipt(trx, actor, { operation: 'sell', shiftId, patientId: patient.id, paymentId, content });
        await this.log(trx, actor, paymentId, patient.id, `аванс ${rub(total)}`);
        return [id];
      }),
    );
  }

  /**
   * КСС-06. Деньги возвращаются тем же способом, каким пришли. Цена услуги снижается на сумму возврата,
   * поэтому новый долг не появляется. Так же оформляется скидка, согласованная после оплаты.
   */
  async refund(actor: Actor, key: string, input: RefundDto): Promise<ReceiptDto[]> {
    return this.printed(
      await this.db.transaction().execute(async (trx) => {
        const source = await trx.selectFrom('payment').select(['patient_id', 'kind', 'appointment_id']).where('id', '=', input.paymentId).where('clinic_id', '=', actor.clinicId).where('kind', '<>', 'refund').executeTakeFirst();
        if (!source) throw notFound('Оплата не найдена.');
        const patient = await this.patientReader.row(trx, actor, source.patient_id, true);
        const done = await this.replay(trx, actor, key, input);
        if (done) return done;
        const shiftId = await this.shifts.current(trx, actor);

        const left = await this.left(trx, input.paymentId);
        if (left.leftKop !== input.expectedLeftKop) throw changed(`К возврату по этой оплате осталось ${rub(left.leftKop)}. Возможно, возврат уже прошёл. Проверьте чеки пациента.`);
        const total = sum(input.lines, (l) => l.amountKop);
        const lines = input.lines.map((l) => {
          const of = left.lines.find((x) => x.renderedServiceId === l.renderedServiceId);
          if (!of) throw invalid('Этой услуги нет в выбранной оплате.');
          if (l.amountKop > of.leftKop) throw new ApiException('OVER_REFUND', `${of.name}: вернуть можно не больше ${rub(of.leftKop)}.`);
          return { ...l, name: of.name };
        });
        if (total > left.leftKop) throw new ApiException('OVER_REFUND', `Вернуть можно не больше ${rub(left.leftKop)}.`);
        const tenders = takeFrom(left.tenders)(total);

        const paymentId = await this.record(trx, actor, { kind: 'refund', patientId: patient.id, shiftId, key, input, tenders, appointmentId: source.appointment_id ?? undefined, refundOf: input.paymentId, comment: input.reason });
        const services = lines.flatMap((l) => (l.renderedServiceId ? [{ id: l.renderedServiceId, amountKop: l.amountKop }] : []));
        await this.allocate(trx, paymentId, services);
        await this.lower(trx, patient.id, new Map(services.map((s) => [s.id, s.amountKop])), actor.userId, `Возврат: ${input.reason}`);

        const was = await this.attributes(trx, input.paymentId);
        const content: ReceiptContent = {
          title: source.kind === 'advance' ? 'Возврат аванса' : 'Возврат за услуги',
          lines: lines.map((l) => ({ id: l.renderedServiceId, name: l.name, amountKop: l.amountKop, paidKop: l.amountKop, attribute: refundAttribute(was.get(l.renderedServiceId)) })),
          tenders,
        };
        const id = await this.fiscal.receipt(trx, actor, { operation: 'sellReturn', shiftId, patientId: patient.id, appointmentId: source.appointment_id ?? undefined, paymentId, content });
        await this.log(trx, actor, paymentId, patient.id, `возврат ${rub(total)}: ${input.reason}`);
        return [id];
      }),
    );
  }

  // ------------------------------------------------------------- внутреннее

  /** Неоплаченные услуги визита и долги пациента, уже оформленные в кредит. */
  private async lines(db: Db | Trx, appointmentId: string, patientId: string): Promise<Line[]> {
    const rows = await db
      .selectFrom('rendered_service as r')
      .innerJoin('encounter as e', 'e.id', 'r.encounter_id')
      .innerJoin('treatment_plan_item as i', 'i.id', 'r.plan_item_id')
      .innerJoin('treatment_plan as p', 'p.id', 'r.plan_id')
      .innerJoin('clinic as c', 'c.id', 'r.clinic_id')
      .select(['r.id', 'r.credited_at', 'i.name', 'i.teeth', 'p.number', sql<number>`r.total_kop - rendered_paid(r.id)`.as('due'), sql<string>`to_char(r.rendered_at AT TIME ZONE c.timezone, 'DD.MM.YYYY')`.as('day')])
      .where('r.patient_id', '=', patientId)
      .where('r.cancelled_at', 'is', null)
      .where((eb) => eb.or([eb('r.credited_at', 'is not', null), eb('e.appointment_id', '=', appointmentId)]))
      .where(sql<boolean>`r.total_kop > rendered_paid(r.id)`)
      .orderBy(sql`r.credited_at IS NOT NULL`)
      .orderBy('r.rendered_at')
      .orderBy('i.seq')
      .execute();
    return rows.map((r) => ({
      renderedServiceId: r.id,
      plainName: r.name,
      name: r.credited_at ? `Долг: ${r.name}` : r.name,
      tooth: formatTeeth(r.teeth) || undefined,
      sourceNote: r.credited_at ? `Оказано ${r.day}, переведено в кредит` : `Из плана № ${r.number}, по цене плана`,
      dueKop: r.due,
      today: r.credited_at === null,
    }));
  }

  /** Тот же ключ: возвращаем, что уже проведено. С другими данными — это уже другая операция. */
  private async replay(trx: Trx, actor: Actor, key: string, input: object): Promise<string[] | undefined> {
    const p = await trx
      .selectFrom('payment')
      .select(['id', sql<boolean>`fingerprint = ${JSON.stringify(input)}::jsonb`.as('same')])
      .where('clinic_id', '=', actor.clinicId)
      .where('idempotency_key', '=', key)
      .executeTakeFirst();
    if (!p) return undefined;
    if (!p.same) throw new ApiException('IDEMPOTENCY_MISMATCH', 'Эта операция уже проведена с другими данными. Обновите экран и проверьте чеки пациента.');
    const receipts = await trx.selectFrom('fiscal_receipt').select('id').where('payment_id', '=', p.id).where('corrects', 'is', null).orderBy('seq').execute();
    return receipts.map((r) => r.id);
  }

  private async record(trx: Trx, actor: Actor, o: Operation): Promise<string> {
    const { id } = await trx
      .insertInto('payment')
      .values({
        clinic_id: actor.clinicId,
        patient_id: o.patientId,
        cash_shift_id: o.shiftId,
        kind: o.kind,
        amount_kop: sum(o.tenders, (t) => t.amountKop),
        refund_of: o.refundOf,
        comment: o.comment,
        appointment_id: o.appointmentId,
        idempotency_key: o.key,
        fingerprint: JSON.stringify(o.input),
        created_by: actor.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx.insertInto('payment_tender').values(o.tenders.map((t) => ({ payment_id: id, method: t.kind, amount_kop: t.amountKop }))).execute();
    // Зачёт аванса баланс не меняет: деньги пришли раньше, когда вносили аванс.
    const money = sum(o.tenders.filter((t) => t.kind !== 'advance'), (t) => t.amountKop);
    if (money > 0) await trx.insertInto('ledger_entry').values({ patient_id: o.patientId, kind: o.kind, amount_kop: o.kind === 'refund' ? money : -money, payment_id: id }).execute();
    return id;
  }

  private async allocate(trx: Trx, paymentId: string, lines: { id: string; amountKop: number }[]): Promise<void> {
    const rows = lines.filter((l) => l.amountKop > 0).map((l) => ({ payment_id: paymentId, rendered_service_id: l.id, amount_kop: l.amountKop }));
    if (rows.length > 0) await trx.insertInto('payment_allocation').values(rows).execute();
  }

  /** Снижает цену услуг: скидка или возврат. */
  private async lower(trx: Trx, patientId: string, cuts: Map<string, number>, byUserId: string, comment: string): Promise<void> {
    for (const [id, kop] of cuts) {
      if (kop === 0) continue;
      await trx
        .updateTable('rendered_service')
        .set({ discount_kop: sql`discount_kop + ${kop}`, discount_by: byUserId, discount_comment: sql`concat_ws('; ', discount_comment, ${comment}::text)` })
        .where('id', '=', id)
        .execute();
      await trx.insertInto('ledger_entry').values({ patient_id: patientId, kind: 'discount', amount_kop: -kop, rendered_service_id: id }).execute();
    }
  }

  private async toCredit(trx: Trx, ids: string[]): Promise<void> {
    if (ids.length > 0) await trx.updateTable('rendered_service').set({ credited_at: now }).where('id', 'in', ids).where('credited_at', 'is', null).execute();
  }

  private async advanceOf(db: Db | Trx, patientId: string): Promise<number> {
    const { rows } = await sql<{ kop: number }>`SELECT patient_advance(${patientId}) AS kop`.execute(db);
    return rows[0]!.kop;
  }

  /** Остаток к возврату по одной оплате: по услугам и по способам. */
  private async left(db: Db | Trx, paymentId: string): Promise<RefundableDto> {
    const p = await db.selectFrom('payment').select(['id', 'patient_id', 'kind', 'created_at']).where('id', '=', paymentId).executeTakeFirstOrThrow();
    const signed = (column: string) => sql<number>`sum(CASE p.kind WHEN 'refund' THEN -${sql.ref(column)} ELSE ${sql.ref(column)} END)::bigint`;
    const tenders = await db
      .selectFrom('payment as p')
      .innerJoin('payment_tender as t', 't.payment_id', 'p.id')
      .select(['t.method', signed('t.amount_kop').as('left')])
      .where((eb) => eb.or([eb('p.id', '=', paymentId), eb('p.refund_of', '=', paymentId)]))
      .groupBy('t.method')
      .execute();
    const money: Tender[] = tenders.filter((t) => t.left > 0).map((t) => ({ kind: t.method as TenderMethod, amountKop: t.left }));
    const total = sum(money, (t) => t.amountKop);
    const base = { paymentId, at: p.created_at.toISOString(), tenders: takeFrom(money)(total) };
    if (p.kind === 'advance') {
      // Зачтённый в услуги аванс уже не вернуть: возвращают оплату этих услуг.
      const leftKop = Math.min(total, await this.advanceOf(db, p.patient_id));
      return { ...base, kind: 'advance', leftKop, lines: leftKop > 0 ? [{ name: 'Аванс', leftKop }] : [] };
    }
    const services = await db
      .selectFrom('payment as p')
      .innerJoin('payment_allocation as a', 'a.payment_id', 'p.id')
      .innerJoin('rendered_service as r', 'r.id', 'a.rendered_service_id')
      .innerJoin('treatment_plan_item as i', 'i.id', 'r.plan_item_id')
      .select(['r.id', 'i.name', signed('a.amount_kop').as('left')])
      .where((eb) => eb.or([eb('p.id', '=', paymentId), eb('p.refund_of', '=', paymentId)]))
      .groupBy(['r.id', 'i.id'])
      .orderBy('i.seq')
      .execute();
    return { ...base, kind: 'payment', leftKop: total, lines: services.filter((s) => s.left > 0).map((s) => ({ renderedServiceId: s.id, name: s.name, leftKop: s.left })) };
  }

  /** С каким признаком услуга была в чеке этой оплаты. */
  private async attributes(trx: Trx, paymentId: string): Promise<Map<string | undefined, FiscalAttribute>> {
    const rows = await trx.selectFrom('fiscal_receipt').select('content').where('payment_id', '=', paymentId).where('operation', '=', 'sell').execute();
    return new Map(rows.flatMap((r) => (r.content as unknown as ReceiptContent).lines.map((l) => [l.id, l.attribute] as const)));
  }

  private async printed(ids: string[]): Promise<ReceiptDto[]> {
    await this.fiscal.settle(ids);
    return this.receipts(this.db, { ids });
  }

  /** Свежие сверху; в ответе на операцию — в порядке печати. Чек коррекции отдельной строкой не показывается. */
  private async receipts(db: Db, by: { ids: string[] } | { patientId: string }): Promise<ReceiptDto[]> {
    const rows = await db
      .selectFrom('fiscal_receipt')
      .select(['id', 'seq', 'operation', 'status', 'patient_id', 'content', 'created_at'])
      .where('content', 'is not', null)
      .where('corrects', 'is', null)
      .$if('ids' in by, (q) => q.where('id', 'in', (by as { ids: string[] }).ids))
      .$if('patientId' in by, (q) => q.where('patient_id', '=', (by as { patientId: string }).patientId))
      .orderBy('seq', 'ids' in by ? 'asc' : 'desc')
      .execute();
    return rows.map((r) => {
      const c = r.content as unknown as ReceiptContent;
      return {
        id: r.id,
        number: receiptNumber(r.seq),
        createdAt: r.created_at.toISOString(),
        patientId: r.patient_id!,
        refund: r.operation === 'sellReturn',
        lines: c.lines.map(({ name, amountKop, paidKop, attribute }) => ({ name, amountKop, paidKop, attribute })),
        tenders: c.tenders.filter((t) => t.kind !== 'advance').map((t) => ({ method: t.kind as MoneyMethod, amountKop: t.amountKop })),
        advanceKop: sum(c.tenders.filter((t) => t.kind === 'advance'), (t) => t.amountKop),
        status: r.status === 'done' || r.status === 'corrected' ? 'done' : r.status === 'pending' || r.status === 'sent' ? 'pending' : 'needs_correction',
      };
    });
  }

  /** ПАЦ-06. Чеки и их состав оператор КЦ не видит (КЦ-05). */
  private async events(actor: Actor, patientId: string): Promise<TimelineEventDto[]> {
    if (!can(actor, 'patient.card.view')) return [];
    const receipts = await this.receipts(this.db, { patientId });
    if (receipts.length === 0) return [];
    const authors = await this.db.selectFrom('fiscal_receipt').select(['id', 'created_by']).where('id', 'in', receipts.map((r) => r.id)).execute();
    const names = await staffNames(this.db, authors.map((a) => a.created_by));
    const who = new Map(authors.map((a) => [a.id, names.get(a.created_by) ?? '']));
    return receipts.map((r) => ({
      id: `r-${r.id}`,
      at: r.createdAt,
      type: 'payment' as const,
      text: `${r.refund ? 'Возврат, чек' : 'Чек'} № ${r.number}: ${[...new Set(r.lines.map((l) => `«${l.attribute}»`))].join(', ')}`,
      who: who.get(r.id)!,
      amountKop: (r.refund ? -1 : 1) * sum(r.tenders, (t) => t.amountKop),
    }));
  }

  private log(trx: Trx, actor: Actor, id: string, patientId: string, summary: string): Promise<void> {
    return this.audit.write(trx, actor, { action: 'create', entity: 'payment', entityId: id, patientId, summary });
  }
}

const changed = (message: string) => new ApiException('DUE_CHANGED', message);
const contentLine = ({ id, name, amountKop, paidKop, attribute }: ReceiptContent['lines'][number]) => ({ id, name, amountKop, paidKop, attribute });
/** Возврат за оплаченную часть услуги: признак тот же, но кредита в чеке возврата нет. */
const refundAttribute = (was: FiscalAttribute | undefined): FiscalAttribute => (!was || was.includes('кредит') && was !== 'Оплата кредита' ? 'Полный расчёт' : was);

/** «s•••@mail.ru»: видно, что почта есть, но не какая. */
const hideEmail = (email: string) => email.replace(/^(.?)[^@]*/, '$1•••');

/** БА-5: электронный чек уходит только на адрес, который дал сам пациент. Врач контактов не видит и называет способ, а не адрес. */
function eReceiptAddress(p: PatientRow, to: string | undefined): string | undefined {
  if (!to) return undefined;
  if (to === 'sms' || to === 'email') {
    const address = (to === 'sms' ? p.phone : p.email) as string | null;
    if (!address) throw invalid('В карточке пациента нет адреса для электронного чека.');
    return address;
  }
  if (p.email && to.trim().toLowerCase() === (p.email as string).toLowerCase()) return p.email as string;
  if (normalizePhone(to) === p.phone) return p.phone as string;
  throw invalid('Электронный чек отправляется только на телефон или e-mail из карточки пациента.');
}
