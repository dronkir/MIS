import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { type Selectable, sql } from 'kysely';
import { ApiException } from '../../common/errors';
import { clinicToday, staffNames } from '../../common/text';
import type { Db, Trx } from '../../db/database';
import type { FiscalReceipt } from '../../db/schema';
import { AtolClient, type AtolConfig, AtolOffline, AtolRejected, buildJob, type FiscalOperation, isReceipt, type JobState, type ReceiptContent } from './atol';

export type ReceiptRow = Selectable<FiscalReceipt>;

const LOST = 'Нет связи с кассой: неизвестно, напечатан ли чек.';
/** Касса молчит дольше: чек уходит в «не пробит», очередь идёт дальше (КСС-07). */
const GIVE_UP_MS = 120_000;
/** Сколько кассир ждёт чек на экране. */
const SETTLE_MS = 4_000;
const POLL_MS = 250;
const now = sql<Date>`now()`;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Очередь одной кассы: печатает строго по порядку. Касса соседнего кабинета её не задерживает. */
export class RegisterQueue {
  private readonly log = new Logger('Fiscal');
  private readonly atol: AtolClient;
  private running?: Promise<void>;
  private again = false;
  private stopped = false;
  private reachable = false;

  constructor(
    private readonly db: Db,
    private readonly registerId: string,
    readonly config: AtolConfig,
  ) {
    this.atol = new AtolClient(config);
  }

  /** Отвечал ли Web-сервер кассы при последнем обращении. */
  get online(): boolean {
    return this.reachable;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.running;
  }

  /** Печатает и недолго ждёт. Не успела — допечатает сама, оплата уже сохранена. */
  async settle(ids: string[]): Promise<void> {
    const until = Date.now() + SETTLE_MS;
    while (Date.now() < until) {
      await Promise.race([this.run(), pause(until - Date.now())]);
      const left = await this.db.selectFrom('fiscal_receipt').select('id').where('id', 'in', ids).where('status', 'in', ['pending', 'sent']).execute();
      if (left.length === 0 || !this.reachable) return;
      await pause(POLL_MS);
    }
  }

  async ask(id: string): Promise<JobState> {
    try {
      const s = await this.atol.state(id);
      this.reachable = true;
      return s;
    } catch (e) {
      if (!(e instanceof AtolOffline)) throw e;
      this.reachable = false;
      throw new ApiException('KKT_OFFLINE', 'Касса не на связи. Включите её и повторите.');
    }
  }

  async tick(): Promise<void> {
    try {
      // Любой ответ, даже «нет такого задания», значит, что касса на связи.
      await this.atol.state(randomUUID());
      this.reachable = true;
      await this.heal();
    } catch {
      this.reachable = false;
    }
    await this.run();
  }

  private mine() {
    return this.db.selectFrom('fiscal_receipt').selectAll().where('cash_shift_id', 'in', (eb) => eb.selectFrom('cash_shift').select('cash_shift.id').where('register_id', '=', this.registerId));
  }

  /** Ответ потерялся, а чек мог напечататься: когда связь вернулась, сверяемся с кассой. */
  private async heal(): Promise<void> {
    const lost = await this.mine().where('status', 'in', ['needs_correction', 'error']).where('last_error', '=', LOST).orderBy('seq').execute();
    for (const doc of lost) {
      const s = await this.atol.state(doc.id);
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
      const doc = await this.mine().where('status', 'in', ['pending', 'sent']).orderBy('seq').limit(1).executeTakeFirst();
      if (!doc || !(await this.step(doc))) return;
    }
  }

  /** true — можно продолжать сразу. */
  private async step(doc: ReceiptRow): Promise<boolean> {
    try {
      if (doc.status === 'pending') {
        const request = JSON.stringify(await this.job(doc));
        await this.db.updateTable('fiscal_receipt').set({ request, attempts: doc.attempts + 1, updated_at: now }).where('id', '=', doc.id).execute();
        await this.atol.submit(doc.id, JSON.parse(request) as object[]);
        this.reachable = true;
        await this.db.updateTable('fiscal_receipt').set({ status: 'sent', updated_at: now }).where('id', '=', doc.id).where('status', '=', 'pending').execute();
      }
      const s = await this.atol.state(doc.id);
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

  private async job(doc: ReceiptRow): Promise<object[]> {
    const operator = (await staffNames(this.db, [doc.created_by])).get(doc.created_by) ?? 'Кассир';
    let settledOn: string | undefined;
    if (doc.corrects) {
      const { created_at } = await this.db.selectFrom('fiscal_receipt').select('created_at').where('id', '=', doc.corrects).executeTakeFirstOrThrow();
      settledOn = await clinicToday(this.db as Trx, doc.clinic_id, created_at);
    }
    return buildJob(this.atol.config, { operation: doc.operation as FiscalOperation, content: doc.content as unknown as ReceiptContent | null, operator, settledOn });
  }

  async finish(doc: ReceiptRow, results: { result?: Record<string, unknown> | null }[]): Promise<void> {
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
  private async fail(doc: ReceiptRow, error: string): Promise<void> {
    const status = isReceipt(doc.operation) && !doc.corrects ? 'needs_correction' : 'error';
    await this.db.updateTable('fiscal_receipt').set({ status, last_error: error, updated_at: now }).where('id', '=', doc.id).execute();
  }
}
