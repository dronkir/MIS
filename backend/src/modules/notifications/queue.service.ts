import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { sql } from 'kysely';
import { shortNameOf } from '../../common/text';
import { type Db, InjectDb } from '../../db/database';
import { createGateway, GatewayRefused, type InboundEvent, type SmsGateway } from './gateway';
import { GatewayStatus } from './gateway-status';
import { notBooked } from './recalls.service';
import { isQuiet, RECALL_AT, RECALL_LIFE_DAYS, renderTemplate, type RuleCode, type Settings, visitWindow } from './reminder-rules';
import { RepliesService } from './replies.service';
import { ReminderSettingsService } from './settings.service';

const TICK_MS = 30_000;
const MIN = 60_000;
/** Пока идёт отправка, строку не возьмёт второй исполнитель. Упали посередине — через это время повторим. */
const LEASE_MIN = 2;
const RETRY_MAX_MIN = 10;
const LATE = 'Не успели отправить: не было связи со шлюзом.';
const now = sql<Date>`now()`;

/** НПМ-02, 06: согласие подписано и не отозвано. Без него сам факт обращения в клинику — врачебная тайна. */
const consent = sql<boolean>`(p.notify_channel <> 'none' AND p.notify_opt_out_at IS NULL AND EXISTS (
  SELECT 1 FROM patient_document d WHERE d.patient_id = p.id AND d.kind = 'reminders_consent' AND d.signed_at IS NOT NULL AND d.deleted_at IS NULL))`;

interface Clinic {
  id: string;
  timezone: string;
  address: string;
}

/**
 * Очередь напоминаний (НПМ-01, 02, 04). Каждый круг смотрит, кому пора напомнить, по текущему состоянию визитов,
 * поэтому перенос, отмена и новые настройки учитываются сами. Двойную отправку исключает UNIQUE в БД.
 */
@Injectable()
export class ReminderQueue implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Reminders');
  private gateway: SmsGateway | null;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly settings: ReminderSettingsService,
    private readonly status: GatewayStatus,
    private readonly replies: RepliesService,
  ) {
    this.gateway = createGateway((m) => this.log.error(m));
  }

  /** Очередь ведёт только worker: api отвечает сотрудникам. */
  onApplicationBootstrap(): void {
    if (process.env.WORKER !== '1' || !this.gateway) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    await this.running;
  }

  /** Один круг. Пришедший во время обхода ждёт его конца. */
  tick(): Promise<void> {
    return (this.running ??= this.round()
      // В тексте ошибок БД бывают ПДн: в лог идёт только имя.
      .catch((e: Error & { code?: string }) => this.log.error(`очередь: ${e.name} ${e.code ?? ''}`))
      .finally(() => (this.running = undefined)));
  }

  private async round(): Promise<void> {
    const { gateway } = this;
    if (!gateway) return;
    let online = await this.reach(() => gateway.check());
    if (online && gateway.poll) online = await this.reach(() => gateway.poll!((e) => this.handle(e)));
    const clinics = await this.db.selectFrom('clinic').select(['id', 'timezone', 'address']).execute();
    for (const clinic of clinics) {
      const settings = await this.settings.of(clinic.id);
      await this.planVisits(clinic, settings);
      await this.planRecalls(clinic, settings);
      await this.expire(clinic);
      if (online && !isQuiet(settings, clinic.timezone, new Date())) online = await this.send(gateway, clinic, settings);
    }
    await this.status.report(gateway.name, online);
  }

  private async reach(fn: () => Promise<void>): Promise<boolean> {
    try {
      await fn();
      return true;
    } catch (e) {
      this.log.warn(`шлюз: ${(e as Error).name}`);
      return false;
    }
  }

  private async handle(e: InboundEvent): Promise<void> {
    if (e.kind === 'reply') await this.replies.receive(e.from, e.text);
    else await this.replies.delivered(e.messageId, e.delivered, e.error);
  }

  // ------------------------------------------------------------- кому пора

  private async planVisits(clinic: Clinic, s: Settings): Promise<void> {
    for (const code of ['visit_24h', 'visit_2h'] as const) {
      const rule = s.rules[code];
      if (!rule.enabled) continue;
      const rows = await this.db
        .selectFrom('appointment as a')
        .innerJoin('patient as p', 'p.id', 'a.patient_id')
        .select(['a.id', 'a.patient_id', sql<Date>`lower(a.period)`.as('start'), consent.as('consent')])
        // Когда пациент узнал это время: при записи или при переносе на другое.
        .select(
          sql<Date>`coalesce((SELECT max(h.changed_at) FROM appointment_history h WHERE h.appointment_id = a.id
            AND (h.action = 'create' OR (h.action = 'move' AND lower(h.old_period) <> lower(h.new_period)))), a.created_at)`.as('told_at'),
        )
        .where('a.clinic_id', '=', clinic.id)
        .where('p.deleted_at', 'is', null)
        .where('a.status', 'in', ['booked', 'confirmed'])
        .where('a.cancel_requested_at', 'is', null)
        .where(sql<boolean>`lower(a.period) > now() AND lower(a.period) <= now() + make_interval(hours => ${rule.value})`)
        .where((eb) =>
          eb.not(
            eb.exists(
              eb.selectFrom('notification as n').select('n.id').whereRef('n.appointment_id', '=', 'a.id').where('n.template_code', '=', code).where(sql<boolean>`n.visit_start = lower(a.period)`),
            ),
          ),
        )
        .execute();
      const due = rows.flatMap((r) => {
        const w = visitWindow(code, r.start, s, clinic.timezone);
        const at = Date.now();
        // Записали уже после срока: время пациенту только что назвали.
        if (!w || w.from.getTime() > at || w.until.getTime() <= at || r.told_at > w.from) return [];
        // Отсутствие согласия отмечаем в журнале один раз, а не на каждое правило.
        if (!r.consent && code !== 'visit_24h') return [];
        return [{ clinic_id: clinic.id, patient_id: r.patient_id, appointment_id: r.id, visit_start: r.start, template_code: code, send_after: w.from, expires_at: w.until, ...state(r.consent) }];
      });
      if (due.length) await this.db.insertInto('notification').values(due).onConflict((c) => c.doNothing()).execute();
    }
  }

  /** НПМ-04. Пациенту, который просил перезвонить, сообщение не нужно: ему позвонят. */
  private async planRecalls(clinic: Clinic, s: Settings): Promise<void> {
    const rule = s.rules.recall;
    if (!rule.enabled) return;
    const at = sql<Date>`((t.due_date + ${rule.value}::int + ${RECALL_AT}::time) AT TIME ZONE ${clinic.timezone})`;
    const until = sql<Date>`(${at} + make_interval(days => ${RECALL_LIFE_DAYS}))`;
    const rows = await this.db
      .selectFrom('recall_task as t')
      .innerJoin('patient as p', 'p.id', 't.patient_id')
      .select(['t.id', 't.patient_id', at.as('at'), until.as('until')])
      .where('p.clinic_id', '=', clinic.id)
      .where('p.deleted_at', 'is', null)
      .where('t.status', '=', 'open')
      .where('t.call_on', 'is', null)
      .where(sql<boolean>`${at} <= now() AND now() < ${until}`)
      .where(consent)
      .where((eb) => notBooked(eb as never))
      .where((eb) => eb.not(eb.exists(eb.selectFrom('notification as n').select('n.id').whereRef('n.recall_task_id', '=', 't.id'))))
      .execute();
    const due = rows.map((r) => ({ clinic_id: clinic.id, patient_id: r.patient_id, recall_task_id: r.id, template_code: 'recall', send_after: r.at, expires_at: r.until, ...state(true) }));
    if (due.length) await this.db.insertInto('notification').values(due).onConflict((c) => c.doNothing()).execute();
  }

  private async expire(clinic: Clinic): Promise<void> {
    await this.db
      .updateTable('notification')
      .set({ status: 'failed', error: LATE, updated_at: now })
      .where('clinic_id', '=', clinic.id)
      .where('status', '=', 'scheduled')
      .where('expires_at', '<=', now)
      .execute();
  }

  // --------------------------------------------------------------- отправка

  /** false — связь пропала, остальные подождут следующего круга. */
  private async send(gateway: SmsGateway, clinic: Clinic, s: Settings): Promise<boolean> {
    while (!this.stopped) {
      const n = await this.claim(clinic);
      if (!n) return true;
      const m = await this.compose(n.id, clinic, s);
      if (!m) continue;
      try {
        if (!/^\+79\d{9}$/.test(m.to)) throw new GatewayRefused('Номер не мобильный: SMS на него не дойдёт.');
        const messageId = await gateway.send({ id: n.id, ...m });
        await this.set(n.id, { status: 'sent', channel: 'sms', address: m.to, body: m.text, provider_msg_id: messageId, sent_at: now, error: null });
      } catch (e) {
        if (e instanceof GatewayRefused) {
          await this.set(n.id, { status: 'failed', error: e.message });
          continue;
        }
        this.log.warn(`шлюз: ${(e as Error).name}`);
        await this.set(n.id, { send_after: new Date(Date.now() + Math.min(n.attempts, RETRY_MAX_MIN) * MIN), error: 'Нет связи со шлюзом, повторим.' });
        return false;
      }
    }
    return true;
  }

  private async claim(clinic: Clinic): Promise<{ id: string; attempts: number } | undefined> {
    return this.db
      .updateTable('notification')
      .set({ attempts: sql<number>`attempts + 1`, send_after: sql<Date>`now() + make_interval(mins => ${LEASE_MIN})`, updated_at: now })
      .where('id', '=', (eb) =>
        eb.selectFrom('notification').select('id').where('clinic_id', '=', clinic.id).where('status', '=', 'scheduled').where('send_after', '<=', now).orderBy('send_after').orderBy('id').limit(1).forUpdate().skipLocked(),
      )
      .returning(['id', 'attempts'])
      .executeTakeFirst();
  }

  /** Перед самой отправкой: визит в силе, согласие не отозвано. Текст собирается по последним данным. */
  private async compose(id: string, clinic: Clinic, s: Settings): Promise<{ to: string; text: string } | null> {
    const n = await this.db
      .selectFrom('notification as n')
      .innerJoin('patient as p', 'p.id', 'n.patient_id')
      .leftJoin('appointment as a', 'a.id', 'n.appointment_id')
      .leftJoin('recall_task as t', 't.id', 'n.recall_task_id')
      .innerJoin('employee as e', (j) => j.on((eb) => eb('e.id', '=', eb.fn.coalesce('a.doctor_id', 't.doctor_id'))))
      .select(['n.template_code', 'n.visit_start', 'p.first_name', 'p.phone', 'e.last_name', 'e.first_name as doctor_first', 'e.middle_name', consent.as('consent')])
      .select((eb) =>
        eb
          .case()
          .when('n.appointment_id', 'is not', null)
          .then(sql<boolean>`a.status IN ('booked', 'confirmed') AND a.cancel_requested_at IS NULL AND lower(a.period) = n.visit_start`)
          .else(eb.and([eb('t.status', '=', 'open'), eb('t.call_on', 'is', null), notBooked(eb as never)]))
          .end()
          .as('valid'),
      )
      .where('n.id', '=', id)
      .executeTakeFirstOrThrow();
    if (!n.valid) return this.set(id, { status: 'cancelled' });
    if (!n.consent) return this.set(id, { status: 'skipped_opt_out', channel: null });
    const local = (o: Intl.DateTimeFormatOptions) => (n.visit_start ? new Intl.DateTimeFormat('ru-RU', { timeZone: clinic.timezone, ...o }).format(n.visit_start) : '');
    const text = renderTemplate(s.rules[n.template_code as RuleCode].template, {
      '{имя}': n.first_name,
      '{дата}': local({ day: '2-digit', month: '2-digit' }),
      '{время}': local({ hour: '2-digit', minute: '2-digit' }),
      '{врач}': shortNameOf({ last_name: n.last_name, first_name: n.doctor_first, middle_name: n.middle_name }),
      '{адрес}': clinic.address,
    });
    return { to: n.phone, text };
  }

  private async set(id: string, values: Record<string, unknown>): Promise<null> {
    await this.db.updateTable('notification').set({ ...values, updated_at: now }).where('id', '=', id).execute();
    return null;
  }
}

const state = (consented: boolean) => (consented ? { status: 'scheduled', channel: 'sms' } : { status: 'skipped_opt_out', channel: null });
