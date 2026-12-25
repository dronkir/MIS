import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { normalizePhone } from '../../common/text';
import { type Db, InjectDb } from '../../db/database';
import { PatientsService } from '../patients/patients.service';
import { AppointmentsService } from '../schedule/appointments.service';
import { parseReply } from './reminder-rules';

const now = sql<Date>`now()`;
export type ReplyResult = 'confirmed' | 'cancel_request' | 'opted_out' | 'unknown' | 'no_visit';

/** Ответы пациентов и отчёты о доставке (НПМ-03, 06). Сюда же придёт вебхук, если шлюз работает через него. */
@Injectable()
export class RepliesService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly appointments: AppointmentsService,
    private readonly patients: PatientsService,
  ) {}

  async receive(from: string, text: string): Promise<ReplyResult> {
    const phone = normalizePhone(from);
    const reply = parseReply(text);
    if (!phone || !reply) return 'unknown';
    if (reply === 'stop') return (await this.patients.stopRemindersByPhone(phone)) > 0 ? 'opted_out' : 'unknown';
    return this.db.transaction().execute(async (trx) => {
      // На одном номере бывает семья: ответ относится к последнему вопросу, на который ещё не ответили.
      // Передумал — меняем последний ответ. Визит с тех пор перенесли — ответ к нему уже не относится.
      const n = await trx
        .selectFrom('notification as n')
        .innerJoin('appointment as a', 'a.id', 'n.appointment_id')
        .select(['n.id', 'n.appointment_id', 'n.clinic_id'])
        .where('n.address', '=', phone)
        .where('n.template_code', '=', 'visit_24h')
        .where('n.status', 'in', ['sent', 'delivered'])
        .where('a.status', 'in', ['booked', 'confirmed'])
        .where(sql<boolean>`lower(a.period) = n.visit_start AND n.visit_start > now()`)
        .orderBy(sql`n.reply IS NULL`, 'desc')
        .orderBy('n.sent_at', 'desc')
        .limit(1)
        .forUpdate('a')
        .executeTakeFirst();
      if (!n) return 'no_visit';
      await trx.updateTable('notification').set({ reply, replied_at: now, updated_at: now }).where('id', '=', n.id).execute();
      await this.appointments.patientAnswer(trx, n.clinic_id, n.appointment_id!, reply === 'yes', 'sms');
      return reply === 'yes' ? 'confirmed' : 'cancel_request';
    });
  }

  async delivered(messageId: string, ok: boolean, error?: string): Promise<void> {
    await this.db
      .updateTable('notification')
      .set({ status: ok ? 'delivered' : 'failed', error: ok ? null : (error ?? 'Оператор не доставил сообщение.'), updated_at: now })
      .where('channel', '=', 'sms')
      .where('provider_msg_id', '=', messageId)
      .where('status', '=', 'sent')
      .execute();
  }
}
