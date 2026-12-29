import { Injectable, Logger, Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, notFound } from '../../common/errors';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { atolTaxation, type FiscalOperation, isReceipt, type ReceiptContent } from './atol';
import { RegisterQueue } from './register-queue';

export interface ReceiptInput {
  operation: 'sell' | 'sellReturn';
  shiftId: string;
  patientId: string;
  appointmentId?: string;
  paymentId?: string;
  content: ReceiptContent;
}

const NOT_CONNECTED = 'Касса не подключена.';
const TICK_MS = 5_000;
const now = sql<Date>`now()`;

/**
 * Печать чеков (КСС-04, 05, 07). Чек записывается в транзакции оплаты, а печатается после неё,
 * у каждой кассы в своей очереди. Номер задания — id строки, поэтому повтор второй чек не пробьёт.
 */
@Injectable()
export class FiscalService implements OnApplicationBootstrap, OnModuleDestroy {
  /** СНО одна на юрлицо, поэтому общая для всех касс. */
  private readonly taxation: string | null;
  private readonly queues = new Map<string, RegisterQueue>();
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
  ) {
    this.taxation = atolTaxation((m) => new Logger('Fiscal').error(m));
  }

  onApplicationBootstrap(): void {
    if (!this.taxation) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await Promise.all([...this.queues.values()].map((q) => q.stop()));
  }

  online(registerId: string, url: string | null): boolean {
    return this.queue(registerId, url)?.online ?? false;
  }

  private async tick(): Promise<void> {
    try {
      const registers = await this.db.selectFrom('cash_register').select(['id', 'atol_url']).where('atol_url', 'is not', null).execute();
      await Promise.all(registers.map((r) => this.queue(r.id, r.atol_url)!.tick()));
    } catch (e) {
      new Logger('Fiscal').error(`опрос касс: ${(e as Error).name}`);
    }
  }

  /** Адрес кассы могли сменить с консоли: тогда очередь собирается заново. */
  private queue(registerId: string, url: string | null): RegisterQueue | null {
    if (!this.taxation || !url) return null;
    const had = this.queues.get(registerId);
    if (had?.config.url === url) return had;
    void had?.stop();
    const next = new RegisterQueue(this.db, registerId, { url, taxation: this.taxation });
    this.queues.set(registerId, next);
    return next;
  }

  private registerOf(db: Db | Trx, shiftId: string) {
    return db
      .selectFrom('cash_shift as s')
      .innerJoin('cash_register as c', 'c.id', 's.register_id')
      .innerJoin('room as r', 'r.id', 'c.room_id')
      .select(['c.id', 'c.atol_url', 'r.name'])
      .where('s.id', '=', shiftId)
      .executeTakeFirstOrThrow();
  }

  // -------------------------------------------------------------- в очередь

  /** Внутри транзакции оплаты: деньги и чек сохраняются вместе. */
  async receipt(trx: Trx, actor: Actor, r: ReceiptInput): Promise<string> {
    return this.enqueue(trx, actor, r.operation, r.shiftId, { patient_id: r.patientId, appointment_id: r.appointmentId, payment_id: r.paymentId, content: JSON.stringify(r.content) });
  }

  /** Без кассы смена ведётся только в МиниМис. */
  async shift(trx: Trx, actor: Actor, operation: 'openShift' | 'closeShift' | 'reportX', shiftId: string): Promise<string[]> {
    return (await this.connected(trx, shiftId)) ? [await this.enqueue(trx, actor, operation, shiftId, {})] : [];
  }

  private async connected(trx: Trx, shiftId: string): Promise<boolean> {
    return this.taxation !== null && (await this.registerOf(trx, shiftId)).atol_url !== null;
  }

  private async enqueue(trx: Trx, actor: Actor, operation: FiscalOperation, shiftId: string, rest: { patient_id?: string | null; appointment_id?: string | null; payment_id?: string | null; content?: string; corrects?: string }): Promise<string> {
    const { id } = await trx
      .insertInto('fiscal_receipt')
      .values({ clinic_id: actor.clinicId, cash_shift_id: shiftId, created_by: actor.userId, operation, ...rest, ...(!(await this.connected(trx, shiftId)) && { status: 'needs_correction', last_error: NOT_CONNECTED }) })
      .returning('id')
      .executeTakeFirstOrThrow();
    return id;
  }

  /** После транзакции: печатает и недолго ждёт. Все документы одной операции идут на одну кассу. */
  async settle(ids: string[]): Promise<void> {
    if (!this.taxation || ids.length === 0) return;
    const { cash_shift_id } = await this.db.selectFrom('fiscal_receipt').select('cash_shift_id').where('id', '=', ids[0]!).executeTakeFirstOrThrow();
    const register = await this.registerOf(this.db, cash_shift_id);
    await this.queue(register.id, register.atol_url)?.settle(ids);
  }

  // ------------------------------------------------------- непробитые чеки

  /**
   * КСС-07. Сначала спрашивает кассу о прежних заданиях: если чек на самом деле напечатан, второй не нужен.
   * Иначе ставит чек коррекции на ту же кассу: деньги лежат в ней. Для смены и X-отчёта ставит то же задание заново.
   */
  async punch(actor: Actor, id: string): Promise<void> {
    const doc = await this.db.selectFrom('fiscal_receipt').selectAll().where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
    if (!doc) throw notFound('Чек не найден.');
    const register = await this.registerOf(this.db, doc.cash_shift_id);
    const queue = this.queue(register.id, register.atol_url);
    if (!queue) throw new ApiException('KKT_OFFLINE', NOT_CONNECTED);
    const attempts = await this.db.selectFrom('fiscal_receipt').selectAll().where('corrects', '=', id).orderBy('seq').execute();
    for (const a of [doc, ...attempts]) {
      const s = await queue.ask(a.id);
      if (s.state === 'ready') {
        await queue.finish(a, s.results);
        return;
      }
      if (s.state === 'working') throw new ApiException('KKT_BUSY', 'Касса ещё печатает этот чек. Подождите и обновите экран.');
    }

    const next = await this.db.transaction().execute(async (trx) => {
      const shift = await trx.selectFrom('cash_shift').select('id').where('register_id', '=', register.id).where('closed_at', 'is', null).forShare().executeTakeFirst();
      if (!shift && doc.operation !== 'closeShift') throw new ApiException('CASH_SHIFT_CLOSED', `Откройте смену кассы (${register.name}): чек коррекции пробивается в ней.`);
      const locked = await trx.selectFrom('fiscal_receipt').select('status').where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
      const receipt = isReceipt(doc.operation);
      if (doc.corrects || locked.status !== (receipt ? 'needs_correction' : 'error')) throw new ApiException('INVALID_STATUS', 'Этот чек уже обработан. Обновите экран.');
      if (!receipt) {
        // Закрывают ту же смену, а не текущую: повтор хранит ссылку на свою.
        await trx.updateTable('fiscal_receipt').set({ status: 'corrected', updated_at: now }).where('id', '=', id).execute();
        return this.enqueue(trx, actor, doc.operation as FiscalOperation, doc.cash_shift_id, {});
      }
      const next = await this.enqueue(trx, actor, `${doc.operation}Correction` as FiscalOperation, shift!.id, {
        patient_id: doc.patient_id,
        appointment_id: doc.appointment_id,
        payment_id: doc.payment_id,
        content: JSON.stringify(doc.content),
        corrects: id,
      }).catch((e: { code?: string }) => {
        throw e.code === '23505' ? new ApiException('INVALID_STATUS', 'Чек коррекции уже в очереди.') : e;
      });
      await this.audit.write(trx, actor, { action: 'create', entity: 'fiscal_receipt', entityId: next, patientId: doc.patient_id ?? undefined, summary: `чек коррекции к чеку № ${receiptNumber(doc.seq)}` });
      return next;
    });
    await queue.settle([next]);
  }
}

export const receiptNumber = (seq: number) => String(seq).padStart(4, '0');

@Module({ providers: [FiscalService], exports: [FiscalService] })
export class FiscalModule {}
