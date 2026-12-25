import { randomUUID } from 'node:crypto';
import { Injectable, Logger, Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { type Selectable, sql } from 'kysely';
import { ApiException, notFound } from '../../common/errors';
import { clinicToday, staffNames } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import type { FiscalReceipt } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { AtolClient, atolConfig, AtolOffline, AtolRejected, buildJob, type FiscalOperation, isReceipt, type JobState, type ReceiptContent } from './atol';

type Row = Selectable<FiscalReceipt>;
export interface ReceiptInput {
  operation: 'sell' | 'sellReturn';
  shiftId: string;
  patientId: string;
  appointmentId?: string;
  paymentId?: string;
  content: ReceiptContent;
}

const NOT_CONNECTED = 'Касса не подключена.';
const LOST = 'Нет связи с кассой: неизвестно, напечатан ли чек.';
/** Касса молчит дольше: чек уходит в «не пробит», очередь идёт дальше (КСС-07). */
const GIVE_UP_MS = 120_000;
/** Сколько кассир ждёт чек на экране. */
const SETTLE_MS = 4_000;
const TICK_MS = 5_000;
const POLL_MS = 250;
const now = sql<Date>`now()`;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Очередь кассы (КСС-04, 05, 07). Чек записывается в транзакции оплаты, а печатается после неё,
 * строго по порядку. Номер задания — id строки, поэтому повтор второй чек не пробьёт.
 */
@Injectable()
export class FiscalService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Fiscal');
  private readonly atol: AtolClient | null;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private again = false;
  private stopped = false;
  private reachable = false;

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
  ) {
    const config = atolConfig((m) => this.log.error(m));
    this.atol = config && new AtolClient(config);
  }

  onApplicationBootstrap(): void {
    if (!this.atol) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    await this.running;
  }

  /** Отвечал ли Web-сервер кассы при последнем обращении. */
  get online(): boolean {
    return this.reachable;
  }

  // -------------------------------------------------------------- в очередь

  /** Внутри транзакции оплаты: деньги и чек сохраняются вместе. */
  async receipt(trx: Trx, actor: Actor, r: ReceiptInput): Promise<string> {
    return this.enqueue(trx, actor, r.operation, r.shiftId, { patient_id: r.patientId, appointment_id: r.appointmentId, payment_id: r.paymentId, content: JSON.stringify(r.content) });
  }

  /** Без кассы смена ведётся только в МиниМис. */
  async shift(trx: Trx, actor: Actor, operation: 'openShift' | 'closeShift' | 'reportX', shiftId: string): Promise<string[]> {
    return this.atol ? [await this.enqueue(trx, actor, operation, shiftId, {})] : [];
  }

  private async enqueue(trx: Trx, actor: Actor, operation: FiscalOperation, shiftId: string, rest: { patient_id?: string | null; appointment_id?: string | null; payment_id?: string | null; content?: string; corrects?: string }): Promise<string> {
    const { id } = await trx
      .insertInto('fiscal_receipt')
      .values({ clinic_id: actor.clinicId, cash_shift_id: shiftId, created_by: actor.userId, operation, ...rest, ...(!this.atol && { status: 'needs_correction', last_error: NOT_CONNECTED }) })
      .returning('id')
      .executeTakeFirstOrThrow();
    return id;
  }

  /** После транзакции: печатает и недолго ждёт. Не успела — допечатает сама, оплата уже сохранена. */
  async settle(ids: string[]): Promise<void> {
    if (!this.atol || ids.length === 0) return;
    const until = Date.now() + SETTLE_MS;
    while (Date.now() < until) {
      await Promise.race([this.run(), pause(until - Date.now())]);
      const left = await this.db.selectFrom('fiscal_receipt').select('id').where('id', 'in', ids).where('status', 'in', ['pending', 'sent']).execute();
      if (left.length === 0 || !this.reachable) return;
      await pause(POLL_MS);
    }
  }

  // ------------------------------------------------------- непробитые чеки

  /**
   * КСС-07. Сначала спрашивает кассу о прежних заданиях: если чек на самом деле напечатан, второй не нужен.
   * Иначе ставит чек коррекции, а для смены и X-отчёта — то же задание заново.
   */
  async punch(actor: Actor, id: string): Promise<void> {
    if (!this.atol) throw new ApiException('KKT_OFFLINE', NOT_CONNECTED);
    const doc = await this.db.selectFrom('fiscal_receipt').selectAll().where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
    if (!doc) throw notFound('Чек не найден.');
    const attempts = await this.db.selectFrom('fiscal_receipt').selectAll().where('corrects', '=', id).orderBy('seq').execute();
    for (const a of [doc, ...attempts]) {
      const s = await this.ask(a.id);
      if (s.state === 'ready') {
        await this.finish(a, s.results);
        return;
      }
      if (s.state === 'working') throw new ApiException('KKT_BUSY', 'Касса ещё печатает этот чек. Подождите и обновите экран.');
    }

    const next = await this.db.transaction().execute(async (trx) => {
      const shift = await trx.selectFrom('cash_shift').select('id').where('clinic_id', '=', actor.clinicId).where('closed_at', 'is', null).forShare().executeTakeFirst();
      if (!shift && doc.operation !== 'closeShift') throw new ApiException('CASH_SHIFT_CLOSED', 'Откройте кассовую смену: чек коррекции пробивается в ней.');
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
    await this.settle([next]);
  }

  private async ask(id: string): Promise<JobState> {
    try {
      const s = await this.atol!.state(id);
      this.reachable = true;
      return s;
    } catch (e) {
      if (!(e instanceof AtolOffline)) throw e;
      this.reachable = false;
      throw new ApiException('KKT_OFFLINE', 'Касса не на связи. Включите её и повторите.');
    }
  }

  // ---------------------------------------------------------------- очередь

  private async tick(): Promise<void> {
    try {
      // Любой ответ, даже «нет такого задания», значит, что касса на связи.
      await this.atol!.state(randomUUID());
      this.reachable = true;
      await this.heal();
    } catch {
      this.reachable = false;
    }
    await this.run();
  }

  /** Ответ потерялся, а чек мог напечататься: когда связь вернулась, сверяемся с кассой. */
  private async heal(): Promise<void> {
    const lost = await this.db.selectFrom('fiscal_receipt').selectAll().where('status', 'in', ['needs_correction', 'error']).where('last_error', '=', LOST).orderBy('seq').execute();
    for (const doc of lost) {
      const s = await this.atol!.state(doc.id);
      if (s.state === 'ready') await this.finish(doc, s.results);
      else if (s.state !== 'working') await this.db.updateTable('fiscal_receipt').set({ last_error: 'Касса была недоступна, чек не напечатан.' }).where('id', '=', doc.id).execute();
    }
  }

  /** Очередь обходит один исполнитель; пришедшие во время обхода ждут следующего круга. */
  private run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.drain()
      .catch((e: Error) => this.log.error(`очередь: ${e.name}`))
      .finally(() => {
        this.running = undefined;
        if (this.again && !this.stopped) {
          this.again = false;
          void this.run();
        }
      });
    return this.running;
  }

  private async drain(): Promise<void> {
    while (!this.stopped) {
      const doc = await this.db.selectFrom('fiscal_receipt').selectAll().where('status', 'in', ['pending', 'sent']).orderBy('seq').limit(1).executeTakeFirst();
      if (!doc || !(await this.step(doc))) return;
    }
  }

  /** true — можно продолжать сразу. */
  private async step(doc: Row): Promise<boolean> {
    try {
      if (doc.status === 'pending') {
        const request = JSON.stringify(await this.job(doc));
        await this.db.updateTable('fiscal_receipt').set({ request, attempts: doc.attempts + 1, updated_at: now }).where('id', '=', doc.id).execute();
        await this.atol!.submit(doc.id, JSON.parse(request) as object[]);
        this.reachable = true;
        await this.db.updateTable('fiscal_receipt').set({ status: 'sent', updated_at: now }).where('id', '=', doc.id).where('status', '=', 'pending').execute();
      }
      const s = await this.atol!.state(doc.id);
      this.reachable = true;
      if (s.state === 'ready') await this.finish(doc, s.results);
      else if (s.state === 'failed') await this.fail(doc, s.error);
      else if (s.state === 'missing') await this.fail(doc, 'Касса не помнит этот чек. Проверьте чековую ленту, прежде чем пробивать коррекцию.');
      else await pause(POLL_MS);
      return true;
    } catch (e) {
      if (e instanceof AtolRejected) {
        await this.fail(doc, e.message);
        return true;
      }
      if (!(e instanceof AtolOffline)) throw e;
      this.reachable = false;
      if (Date.now() - doc.created_at.getTime() < GIVE_UP_MS) return false;
      await this.fail(doc, LOST);
      return true;
    }
  }

  private async job(doc: Row): Promise<object[]> {
    const operator = (await staffNames(this.db, [doc.created_by])).get(doc.created_by) ?? 'Кассир';
    let settledOn: string | undefined;
    if (doc.corrects) {
      const { created_at } = await this.db.selectFrom('fiscal_receipt').select('created_at').where('id', '=', doc.corrects).executeTakeFirstOrThrow();
      settledOn = await clinicToday(this.db as Trx, doc.clinic_id, created_at);
    }
    return buildJob(this.atol!.config, { operation: doc.operation as FiscalOperation, content: doc.content as unknown as ReceiptContent | null, operator, settledOn });
  }

  private async finish(doc: Row, results: { result?: Record<string, unknown> | null }[]): Promise<void> {
    const params = (results.at(-1)?.result?.fiscalParams ?? {}) as { fnNumber?: string; fiscalDocumentNumber?: number; fiscalDocumentSign?: string; fiscalDocumentDateTime?: string; shiftNumber?: number };
    const at = params.fiscalDocumentDateTime ? new Date(params.fiscalDocumentDateTime) : new Date();
    await this.db.transaction().execute(async (trx) => {
      await trx
        .updateTable('fiscal_receipt')
        .set({
          status: 'done',
          last_error: null,
          result: JSON.stringify(results),
          fn_number: params.fnNumber,
          fd_number: params.fiscalDocumentNumber,
          fiscal_sign: params.fiscalDocumentSign,
          receipt_at: Number.isNaN(at.getTime()) ? new Date() : at,
          updated_at: now,
        })
        .where('id', '=', doc.id)
        .execute();
      if (doc.corrects) await trx.updateTable('fiscal_receipt').set({ status: 'corrected', updated_at: now }).where('id', '=', doc.corrects).execute();
      if (doc.operation === 'openShift' || doc.operation === 'closeShift') {
        await trx
          .updateTable('cash_shift')
          .set({ ...(params.shiftNumber && { fn_shift_number: params.shiftNumber }), ...(doc.operation === 'closeShift' && { z_report: JSON.stringify(results.map((r) => r.result ?? null)) }) })
          .where('id', '=', doc.cash_shift_id)
          .execute();
      }
    });
  }

  /** Коррекцию и смену повторяют отдельно; обычный чек ждёт чека коррекции. */
  private async fail(doc: Row, error: string): Promise<void> {
    const status = isReceipt(doc.operation) && !doc.corrects ? 'needs_correction' : 'error';
    await this.db.updateTable('fiscal_receipt').set({ status, last_error: error, updated_at: now }).where('id', '=', doc.id).execute();
  }
}

export const receiptNumber = (seq: number) => String(seq).padStart(4, '0');

@Module({ providers: [FiscalService], exports: [FiscalService] })
export class FiscalModule {}
