import { Global, Injectable, Module } from '@nestjs/common';
import { sql } from 'kysely';
import { type Db, InjectDb, type Trx } from '../../db/database';
import type { Json } from '../../db/schema';
import type { Actor } from '../auth/actor';

export interface AuditEntry {
  /** view, create, update, print, export, login, login_failed … */
  action: string;
  /** patient, encounter, employee, payment … */
  entity: string;
  entityId?: string;
  /** Для отчёта «кто открывал карточку». */
  patientId?: string;
  /** {поле: [было, стало]} */
  diff?: Record<string, [Json, Json]>;
  /** Фраза для истории на экране. Без паролей и медицинских сведений. */
  summary?: string;
}

/** Экраны перечитывают данные сами: одно открытие — одна запись в журнале. */
const VIEW_LOG_MINUTES = 15;

/** Система или ещё не вошедший человек: вход, фоновые задачи. */
export type AuditSource = Pick<Actor, 'userId' | 'sessionId' | 'ip'> | { userId?: string; sessionId?: string; ip?: string };

/**
 * Журнал действий (АДМ-03). Принимает только транзакцию: действие и запись о нём
 * сохраняются вместе. Цепочку хэшей считает БД и держит блокировку до конца
 * транзакции, поэтому вызывайте write последним шагом.
 */
@Injectable()
export class AuditService {
  constructor(@InjectDb() private readonly db: Db) {}

  async write(trx: Trx, by: AuditSource, e: AuditEntry): Promise<void> {
    await trx
      .insertInto('audit_log')
      .values({
        user_id: by.userId,
        session_id: by.sessionId,
        ip: by.ip,
        action: e.action,
        entity: e.entity,
        entity_id: e.entityId,
        patient_id: e.patientId,
        diff: e.diff && JSON.stringify(e.diff),
        summary: e.summary,
      })
      .execute();
  }

  /** Просмотр карточки, плана или приёма: один раз за сеанс в 15 минут. */
  async viewed(actor: Actor, e: Required<Pick<AuditEntry, 'entity' | 'entityId' | 'patientId' | 'summary'>>): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      // Экран открывает карточку, историю и визиты одновременно: в журнале это одно открытие.
      await sql`SELECT pg_advisory_xact_lock(hashtext(${actor.sessionId}), hashtext(${e.entityId}))`.execute(trx);
      const seen = await trx
        .selectFrom('audit_log')
        .select('id')
        .where('patient_id', '=', e.patientId)
        .where('entity', '=', e.entity)
        .where('entity_id', '=', e.entityId)
        .where('session_id', '=', actor.sessionId)
        .where('action', '=', 'view')
        .where('at', '>', sql<Date>`now() - make_interval(mins => ${VIEW_LOG_MINUTES})`)
        .executeTakeFirst();
      if (!seen) await this.write(trx, actor, { action: 'view', ...e });
    });
  }
}

@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
