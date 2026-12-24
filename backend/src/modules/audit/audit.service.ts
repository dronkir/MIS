import { Global, Injectable, Module } from '@nestjs/common';
import type { Trx } from '../../db/database';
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

/** Система или ещё не вошедший человек: вход, фоновые задачи. */
export type AuditSource = Pick<Actor, 'userId' | 'sessionId' | 'ip'> | { userId?: string; sessionId?: string; ip?: string };

/**
 * Журнал действий (АДМ-03). Принимает только транзакцию: действие и запись о нём
 * сохраняются вместе. Цепочку хэшей считает БД и держит блокировку до конца
 * транзакции, поэтому вызывайте write последним шагом.
 */
@Injectable()
export class AuditService {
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
}

@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
