import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { invalid } from '../../common/errors';
import { shortNameOf } from '../../common/text';
import { type Db, InjectDb } from '../../db/database';
import type { Json } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { GatewayStatus } from './gateway-status';
import type { LOG_STATUSES, NotificationLogEntryDto, ReminderSettingsDto, ReminderSettingsInputDto } from './notifications.dto';
import { DEFAULTS, RULE_CODES, type RuleCode, RULES, type Settings, wrongVars } from './reminder-rules';

const LOG_LIMIT = 200;

/** Настройки и журнал отправки (НПМ-01, 05, 06). */
@Injectable()
export class ReminderSettingsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly gateway: GatewayStatus,
  ) {}

  async of(clinicId: string, db: Db = this.db): Promise<Settings> {
    const s = await db.selectFrom('reminder_settings').select(['quiet_from', 'quiet_to', 'rules']).where('clinic_id', '=', clinicId).executeTakeFirst();
    return s ? { rules: s.rules as unknown as Settings['rules'], quietFrom: s.quiet_from.slice(0, 5), quietTo: s.quiet_to.slice(0, 5) } : DEFAULTS;
  }

  async view(actor: Actor): Promise<ReminderSettingsDto> {
    const [s, gateway] = await Promise.all([this.of(actor.clinicId), this.gateway.read()]);
    return {
      rules: RULE_CODES.map((code) => ({ code, name: RULES[code].name, hint: RULES[code].hint, unit: RULES[code].unit, ...s.rules[code] })),
      quietFrom: s.quietFrom,
      quietTo: s.quietTo,
      smsProvider: gateway?.name ?? null,
    };
  }

  async save(actor: Actor, input: ReminderSettingsInputDto): Promise<void> {
    if (input.quietFrom === input.quietTo) throw invalid('Начало и конец тихих часов совпадают: ночью напоминания отправлять нельзя.');
    for (const r of input.rules) {
      const { name, max } = RULES[r.code];
      if (r.value > max) throw invalid(`«${name}»: не больше ${max}.`);
      const bad = wrongVars(r.code, r.template);
      if (bad.length) throw invalid(`«${name}»: такие подстановки здесь не действуют: ${bad.join(', ')}.`);
    }
    const rules = Object.fromEntries(input.rules.map(({ code, value, enabled, template }) => [code, { value, enabled, template }])) as Settings['rules'];
    if (rules.visit_2h.value >= rules.visit_24h.value) throw invalid('Напоминание в день визита должно уходить позже первого.');
    await this.db.transaction().execute(async (trx) => {
      // Строки ещё может не быть, поэтому очередь к настройкам держит клиника.
      await trx.selectFrom('clinic').select('id').where('id', '=', actor.clinicId).forNoKeyUpdate().execute();
      const old = await this.of(actor.clinicId, trx);
      const row = { quiet_from: input.quietFrom, quiet_to: input.quietTo, rules: JSON.stringify(rules), updated_by: actor.userId };
      await trx
        .insertInto('reminder_settings')
        .values({ clinic_id: actor.clinicId, ...row })
        .onConflict((c) => c.column('clinic_id').doUpdateSet({ ...row, updated_at: sql<Date>`now()` }))
        .execute();
      const diff: Record<string, [Json, Json]> = {};
      const note = (field: string, was: Json, is: Json) => was !== is && (diff[field] = [was, is]);
      note('quietFrom', old.quietFrom, input.quietFrom);
      note('quietTo', old.quietTo, input.quietTo);
      for (const code of RULE_CODES) for (const f of ['value', 'enabled', 'template'] as const) note(`${code}.${f}`, old.rules[code][f], rules[code][f]);
      await this.audit.write(trx, actor, { action: 'update', entity: 'reminder_settings', entityId: actor.clinicId, diff, summary: 'настройки напоминаний изменены' });
    });
  }

  /** Последние сообщения, свежие сверху. То, что не понадобилось из-за отмены или переноса, не показываем. */
  async log(actor: Actor): Promise<NotificationLogEntryDto[]> {
    const rows = await this.db
      .selectFrom('notification as n')
      .innerJoin('patient as p', 'p.id', 'n.patient_id')
      .select(['n.id', 'n.template_code', 'n.channel', 'n.status', 'n.error', 'n.reply', 'n.created_at', 'n.sent_at', 'p.last_name', 'p.first_name', 'p.middle_name'])
      .where('n.clinic_id', '=', actor.clinicId)
      .where('n.status', '<>', 'cancelled')
      .orderBy('n.created_at', 'desc')
      .orderBy('n.id')
      .limit(LOG_LIMIT)
      .execute();
    return rows.map((r) => ({
      id: r.id,
      at: (r.sent_at ?? r.created_at).toISOString(),
      patientName: shortNameOf(r),
      kind: RULES[r.template_code as RuleCode].name,
      channel: r.channel as 'sms' | 'telegram' | null,
      status: logStatus(r.status, r.reply),
      error: r.error ?? undefined,
    }));
  }
}

function logStatus(status: string, reply: string | null): (typeof LOG_STATUSES)[number] {
  if (reply) return reply === 'yes' ? 'confirmed' : 'cancel_request';
  if (status === 'scheduled') return 'queued';
  if (status === 'skipped_opt_out') return 'opted_out';
  return status as 'sent' | 'delivered' | 'failed';
}
