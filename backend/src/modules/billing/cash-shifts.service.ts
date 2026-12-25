import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException } from '../../common/errors';
import { shortNameOf, staffNames } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import { type Actor, can } from '../auth/actor';
import { isReceipt, type ReceiptContent } from '../fiscal/atol';
import { FiscalService, receiptNumber } from '../fiscal/fiscal.service';
import { GatewayStatus } from '../notifications/gateway-status';
import type { ClinicStatusDto, FiscalProblemDto, MethodSumsDto, ShiftTotalsDto } from './billing.dto';

const now = sql<Date>`now()`;
/** Ограничение ККТ: в смене старше суток чек не пробить. */
const EXPIRED = sql<boolean>`opened_at < now() - interval '24 hours'`;
const OPERATION_TITLE: Record<string, string> = { openShift: 'Открытие смены', closeShift: 'Закрытие смены, Z-отчёт', reportX: 'X-отчёт' };

export const shiftClosed = () => new ApiException('CASH_SHIFT_CLOSED', 'Кассовая смена закрыта. Откройте её в разделе «Касса».');

/** Кассовая смена (КСС-05). */
@Injectable()
export class CashShiftsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly fiscal: FiscalService,
    private readonly gateway: GatewayStatus,
  ) {}

  /** Видно всем: из строки состояния. Кто кассир и сколько денег — здесь не сообщается никому лишнему. */
  async status(actor: Actor): Promise<ClinicStatusDto> {
    const s = await this.db.selectFrom('cash_shift').select(['number', 'opened_at', 'opened_by', EXPIRED.as('expired')]).where('clinic_id', '=', actor.clinicId).where('closed_at', 'is', null).executeTakeFirst();
    const cashier = s && can(actor, 'payment.create') ? (await staffNames(this.db, [s.opened_by])).get(s.opened_by) : undefined;
    return {
      cashShift: s ? { open: true, number: s.number, openedAt: s.opened_at.toISOString(), cashier: cashier ?? '', expired: s.expired } : null,
      fiscalOnline: this.fiscal.online,
      gatewayOnline: (await this.gateway.read())?.online ?? false,
    };
  }

  /** Открытая смена для денежной операции. Закрыть её до конца транзакции нельзя. */
  async current(trx: Trx, actor: Actor): Promise<string> {
    const s = await trx.selectFrom('cash_shift').select(['id', 'number', EXPIRED.as('expired')]).where('clinic_id', '=', actor.clinicId).where('closed_at', 'is', null).forShare().executeTakeFirst();
    if (!s) throw shiftClosed();
    if (s.expired) throw new ApiException('CASH_SHIFT_EXPIRED', `Смена № ${s.number} открыта больше суток, касса не пробьёт чек. Закройте её и откройте новую.`);
    return s.id;
  }

  async open(actor: Actor): Promise<void> {
    const docs = await this.db
      .transaction()
      .execute(async (trx) => {
        const last = await trx.selectFrom('cash_shift').select(['number', 'closed_at']).where('clinic_id', '=', actor.clinicId).orderBy('number', 'desc').limit(1).executeTakeFirst();
        if (last && !last.closed_at) throw alreadyOpen();
        const number = (last?.number ?? 0) + 1;
        const { id } = await trx.insertInto('cash_shift').values({ clinic_id: actor.clinicId, number, opened_by: actor.userId }).returning('id').executeTakeFirstOrThrow();
        const queued = await this.fiscal.shift(trx, actor, 'openShift', id);
        await this.audit.write(trx, actor, { action: 'create', entity: 'cash_shift', entityId: id, summary: `кассовая смена № ${number} открыта` });
        return queued;
      })
      .catch((e: { code?: string }) => {
        throw e.code === '23505' ? alreadyOpen() : e;
      });
    await this.fiscal.settle(docs);
  }

  /** Закрыть нельзя, пока пациент ждёт в «К оплате» или чек печатается. Просроченную смену закрыть можно всегда. */
  async close(actor: Actor, number: number): Promise<void> {
    const docs = await this.db.transaction().execute(async (trx) => {
      const s = await trx.selectFrom('cash_shift').select(['id', 'number', EXPIRED.as('expired')]).where('clinic_id', '=', actor.clinicId).where('closed_at', 'is', null).forUpdate().executeTakeFirst();
      if (!s || s.number !== number) throw new ApiException('CASH_SHIFT_CLOSED', `Смена № ${number} уже закрыта. Обновите экран.`);
      const waiting = await this.waitingCount(trx, actor);
      if (waiting > 0 && !s.expired) throw new ApiException('TO_PAY_NOT_EMPTY', `В очереди «К оплате» пациентов: ${waiting}. Примите оплату или переведите визит в долг.`);
      const printing = await trx.selectFrom('fiscal_receipt').select('id').where('cash_shift_id', '=', s.id).where('status', 'in', ['pending', 'sent']).where('content', 'is not', null).limit(1).executeTakeFirst();
      if (printing) throw new ApiException('RECEIPTS_IN_PROGRESS', 'Касса ещё печатает чеки. Подождите минуту и повторите.');
      await trx.updateTable('cash_shift').set({ closed_at: now, closed_by: actor.userId }).where('id', '=', s.id).execute();
      const queued = await this.fiscal.shift(trx, actor, 'closeShift', s.id);
      await this.audit.write(trx, actor, { action: 'update', entity: 'cash_shift', entityId: s.id, summary: `кассовая смена № ${s.number} закрыта` });
      return queued;
    });
    await this.fiscal.settle(docs);
  }

  /** Итоги открытой смены по данным МиниМис. */
  async totals(actor: Actor): Promise<ShiftTotalsDto> {
    const s = await this.db.selectFrom('cash_shift').select(['id', 'number']).where('clinic_id', '=', actor.clinicId).where('closed_at', 'is', null).executeTakeFirst();
    if (!s) throw shiftClosed();
    const rows = await this.db
      .selectFrom('payment as p')
      .innerJoin('payment_tender as t', 't.payment_id', 'p.id')
      .select([sql<boolean>`p.kind = 'refund'`.as('refund'), 't.method', sql<number>`sum(t.amount_kop)::bigint`.as('kop')])
      .where('p.cash_shift_id', '=', s.id)
      .where('t.method', '<>', 'advance')
      .groupBy([sql`1`, 't.method'])
      .execute();
    const sums = (refund: boolean): MethodSumsDto => ({ cash: 0, card: 0, sbp: 0, ...Object.fromEntries(rows.filter((r) => r.refund === refund).map((r) => [r.method, r.kop])) });
    return { number: s.number, received: sums(false), refunded: sums(true) };
  }

  /** X-отчёт печатает касса; смену он не закрывает. */
  async printX(actor: Actor): Promise<void> {
    if (!this.fiscal.online) throw new ApiException('KKT_OFFLINE', 'Касса не на связи: X-отчёт печатает она. Итоги смены видны на экране.');
    const docs = await this.db.transaction().execute(async (trx) => {
      const s = await trx.selectFrom('cash_shift').select('id').where('clinic_id', '=', actor.clinicId).where('closed_at', 'is', null).forShare().executeTakeFirst();
      if (!s) throw shiftClosed();
      const queued = await this.fiscal.shift(trx, actor, 'reportX', s.id);
      await this.audit.write(trx, actor, { action: 'print', entity: 'cash_shift', entityId: s.id, summary: 'X-отчёт' });
      return queued;
    });
    await this.fiscal.settle(docs);
  }

  /** КСС-07: что касса не напечатала. Чеки прошлых смен тоже здесь, пока их не пробьют. */
  async problems(actor: Actor): Promise<FiscalProblemDto[]> {
    const rows = await this.db
      .selectFrom('fiscal_receipt as f')
      .leftJoin('patient as p', 'p.id', 'f.patient_id')
      .select(['f.id', 'f.seq', 'f.operation', 'f.status', 'f.content', 'f.last_error', 'f.created_at', 'p.last_name', 'p.first_name', 'p.middle_name'])
      .select((eb) => eb.exists(eb.selectFrom('fiscal_receipt as c').select('c.id').whereRef('c.corrects', '=', 'f.id').where('c.status', 'in', ['pending', 'sent'])).as('correcting'))
      .where('f.clinic_id', '=', actor.clinicId)
      .where('f.corrects', 'is', null)
      .where('f.status', 'in', ['pending', 'sent', 'needs_correction', 'error'])
      .orderBy('f.seq')
      .execute();
    return rows.map((r) => {
      const content = r.content as unknown as ReceiptContent | null;
      return {
        id: r.id,
        number: receiptNumber(r.seq),
        createdAt: r.created_at.toISOString(),
        title: content ? `${r.operation === 'sellReturn' ? 'Возврат. ' : ''}${content.title}` : OPERATION_TITLE[r.operation]!,
        patientName: isReceipt(r.operation) ? shortNameOf(r as { last_name: string; first_name: string; middle_name: string | null }) : undefined,
        amountKop: content?.lines.reduce((s, l) => s + l.amountKop, 0) ?? 0,
        error: r.last_error ?? undefined,
        inProgress: Boolean(r.correcting) || r.status === 'pending' || r.status === 'sent',
      };
    });
  }

  private async waitingCount(trx: Trx, actor: Actor): Promise<number> {
    const { n } = await trx
      .selectFrom('rendered_service')
      .select(sql<number>`count(DISTINCT encounter_id)`.as('n'))
      .where('clinic_id', '=', actor.clinicId)
      .where('cancelled_at', 'is', null)
      .where('credited_at', 'is', null)
      .where(sql<boolean>`total_kop > rendered_paid(id)`)
      .executeTakeFirstOrThrow();
    return n;
  }
}

const alreadyOpen = () => new ApiException('CASH_SHIFT_OPEN', 'Смена уже открыта. Обновите экран.');
