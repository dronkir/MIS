import { Injectable } from '@nestjs/common';
import { type ExpressionBuilder, sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { clinicToday, shortNameOf, staffNames } from '../../common/text';
import { type Db, InjectDb } from '../../db/database';
import type { DB } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import type { RecallAttemptDto, RecallAttemptInputDto, RecallOutcome, RecallTaskDto } from './notifications.dto';

const OUTCOME: Record<RecallOutcome, string> = { no_answer: 'не дозвонились', call_later: 'просит перезвонить', declined: 'отказался' };

/** Пациент ещё не записан и после назначения не приходил. Отменил запись — снова не записан. */
export const notBooked = (eb: ExpressionBuilder<DB & { t: DB['recall_task'] }, 't'>) =>
  eb.not(
    eb.exists(
      eb
        .selectFrom('appointment as v')
        .select('v.id')
        .whereRef('v.patient_id', '=', 't.patient_id')
        .where(
          sql<boolean>`((v.status IN ('booked', 'confirmed') AND lower(v.period) > now())
            OR (v.status IN ('arrived', 'in_chair', 'completed') AND lower(v.period) > t.created_at))`,
        ),
    ),
  );

/** Обзвон по сроку повторного визита (ДНВ-07). */
@Injectable()
export class RecallsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async list(actor: Actor): Promise<RecallTaskDto[]> {
    const today = await clinicToday(this.db as never, actor.clinicId);
    const rows = await this.db
      .selectFrom('recall_task as t')
      .innerJoin('patient as p', 'p.id', 't.patient_id')
      .select(['t.id', 't.patient_id', 't.note', 'p.last_name', 'p.first_name', 'p.middle_name', 'p.phone'])
      .select((eb) => [
        sql<string>`coalesce(t.call_on, t.due_date)`.as('due'),
        eb.exists(eb.selectFrom('patient_marker as m').select('m.code').whereRef('m.patient_id', '=', 'p.id').where('m.code', '=', 'no_calls')).as('no_calls'),
      ])
      .where('p.clinic_id', '=', actor.clinicId)
      .where('p.deleted_at', 'is', null)
      .where('t.status', 'in', ['open', 'reminded'])
      .where(sql<string>`coalesce(t.call_on, t.due_date)`, '<=', today)
      .where((eb) => notBooked(eb as never))
      .orderBy(sql`coalesce(t.call_on, t.due_date)`)
      .orderBy('t.created_at')
      .orderBy('t.id')
      .execute();
    if (rows.length === 0) return [];
    const calls = await this.db.selectFrom('recall_attempt').selectAll().where('recall_task_id', 'in', rows.map((r) => r.id)).orderBy('id').execute();
    const names = await staffNames(this.db, calls.map((c) => c.called_by));
    const attempts = new Map<string, RecallAttemptDto[]>();
    for (const c of calls) {
      const list = attempts.get(c.recall_task_id) ?? [];
      list.push({ at: c.at.toISOString(), by: names.get(c.called_by) ?? '', outcome: c.outcome as RecallOutcome, note: c.note ?? undefined });
      attempts.set(c.recall_task_id, list);
    }
    return rows.map((r) => ({
      id: r.id,
      patientId: r.patient_id,
      patientName: shortNameOf(r),
      patientPhone: r.phone,
      reason: r.note ?? 'Врач назначил повторный визит',
      dueDate: r.due,
      noCalls: Boolean(r.no_calls) || undefined,
      attempts: attempts.get(r.id) ?? [],
    }));
  }

  attempt(actor: Actor, id: string, { outcome, nextDate, note }: RecallAttemptInputDto): Promise<void> {
    return this.db.transaction().execute(async (trx) => {
      const t = await trx
        .selectFrom('recall_task as t')
        .innerJoin('patient as p', 'p.id', 't.patient_id')
        .select(['t.patient_id', 't.status'])
        .where('t.id', '=', id)
        .where('p.clinic_id', '=', actor.clinicId)
        .forUpdate('t')
        .executeTakeFirst();
      if (!t) throw notFound('Задача на звонок не найдена.');
      if (!['open', 'reminded'].includes(t.status)) throw new ApiException('INVALID_STATUS', 'Пациент уже отказался от повторного визита. Обновите экран.');
      const later = outcome === 'call_later';
      if (later && (!nextDate || nextDate <= (await clinicToday(trx, actor.clinicId)))) throw invalid('Укажите будущую дату звонка.');
      if (outcome === 'declined' && !note) throw invalid('Укажите причину отказа.');
      await trx.insertInto('recall_attempt').values({ recall_task_id: id, called_by: actor.userId, outcome, next_date: later ? nextDate : null, note }).execute();
      if (outcome !== 'no_answer') await trx.updateTable('recall_task').set(later ? { call_on: nextDate } : { status: 'declined' }).where('id', '=', id).execute();
      // Комментарий в общий журнал не пишем: в нём бывают сведения о здоровье, он виден в самой задаче.
      await this.audit.write(trx, actor, { action: 'update', entity: 'recall_task', entityId: id, patientId: t.patient_id, summary: `звонок о повторном визите: ${OUTCOME[outcome]}` });
    });
  }
}
