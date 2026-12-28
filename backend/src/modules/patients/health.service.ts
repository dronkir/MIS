import { HttpStatus, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, notFound } from '../../common/errors';
import type { Trx } from '../../db/database';
import type { Json } from '../../db/schema';
import type { Actor } from '../auth/actor';
import { checkAnswers, type HealthAnswers, QUESTIONS_VERSION, type Sex } from './health-questions';
import { type PatientRow, sexOf } from './patient-reader';
import type { DoctorAlertDto } from './patients.dto';
import { PatientsService } from './patients.service';

const now = sql<Date>`now()`;

/**
 * Анкета здоровья и предупреждения врача (ПАЦ-03, ПАЦ-04). Каждая анкета — новая версия,
 * предупреждения врача хранятся отдельно и анкетой не меняются.
 */
@Injectable()
export class HealthService {
  constructor(private readonly patients: PatientsService) {}

  /** Врач заполняет вместе с пациентом: ответы сразу подтверждены. */
  saveByDoctor(actor: Actor, patientId: string, raw: Record<string, unknown>): Promise<void> {
    return this.patients.change(actor, patientId, async (trx, p) => {
      const version = await this.insert(trx, p, raw, { channel: 'doctor', filled_by: actor.userId, confirmed_by: actor.userId, confirmed_at: now });
      await this.patients.log(trx, actor, patientId, 'create', `анкета здоровья заполнена, версия ${version}`);
    });
  }

  /**
   * Для фасада приложения, киоска и ссылки. До подтверждения врачом ответы — «со слов».
   * sex — если пациент сам указал пол, а в карточку его ещё не перенесли: от пола зависят вопросы.
   */
  async submitByPatient(trx: Trx, patientId: string, channel: 'link' | 'kiosk' | 'app', raw: Record<string, unknown>, sex?: Sex): Promise<number> {
    const p = await trx.selectFrom('patient').selectAll().where('id', '=', patientId).forUpdate().executeTakeFirstOrThrow();
    return this.insert(trx, p as PatientRow, raw, { channel }, sex);
  }

  confirm(actor: Actor, patientId: string, version: number): Promise<void> {
    return this.patients.change(actor, patientId, async (trx) => {
      const last = await trx.selectFrom('health_form').select(['id', 'version', 'confirmed_at']).where('patient_id', '=', patientId).orderBy('version', 'desc').executeTakeFirst();
      if (!last) throw notFound('Анкета здоровья ещё не заполнена.');
      if (last.version !== version) throw new ApiException('VERSION_CONFLICT', 'Анкету заполнили заново. Проверьте новые ответы и подтвердите ещё раз.');
      if (last.confirmed_at) return;
      await trx.updateTable('health_form').set({ confirmed_at: now, confirmed_by: actor.userId }).where('id', '=', last.id).execute();
      await this.patients.log(trx, actor, patientId, 'update', `анкета здоровья подтверждена, версия ${version}`);
    });
  }

  addAlert(actor: Actor, patientId: string, text: string): Promise<DoctorAlertDto> {
    return this.patients.change(actor, patientId, async (trx) => {
      const a = await trx.insertInto('patient_alert').values({ patient_id: patientId, note: text, created_by: actor.userId }).returning(['id', 'created_at']).executeTakeFirstOrThrow();
      await this.patients.log(trx, actor, patientId, 'create', 'врач добавил медпредупреждение', undefined, a.id);
      return { id: a.id, text, createdAt: a.created_at.toISOString(), createdBy: actor.name };
    });
  }

  removeAlert(actor: Actor, patientId: string, alertId: string, reason: string): Promise<void> {
    return this.patients.change(actor, patientId, async (trx) => {
      const r = await trx
        .updateTable('patient_alert')
        .set({ deleted_at: now, deleted_by: actor.userId, delete_reason: reason })
        .where('id', '=', alertId)
        .where('patient_id', '=', patientId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (r.numUpdatedRows === 0n) throw notFound('Предупреждение не найдено или уже снято.');
      await this.patients.log(trx, actor, patientId, 'update', 'врач снял медпредупреждение', undefined, alertId);
    });
  }

  private async insert(
    trx: Trx,
    p: PatientRow,
    raw: Record<string, unknown>,
    meta: { channel: string; filled_by?: string; confirmed_by?: string; confirmed_at?: typeof now },
    sex: Sex = sexOf(p),
  ): Promise<number> {
    const { answers, errors } = checkAnswers(raw, sex);
    if (Object.keys(errors).length > 0) {
      throw new ApiException('VALIDATION', 'Ответьте на все вопросы анкеты и уточните ответы «да».', HttpStatus.UNPROCESSABLE_ENTITY, errors);
    }
    const { version } = await trx
      .insertInto('health_form')
      .values((eb) => ({
        ...meta,
        patient_id: p.id,
        questions_version: QUESTIONS_VERSION,
        answers: JSON.stringify(answers satisfies HealthAnswers) as unknown as Json,
        version: eb.selectFrom('health_form').select(sql<number>`coalesce(max(version), 0) + 1`.as('v')).where('patient_id', '=', p.id),
      }))
      .returning('version')
      .executeTakeFirstOrThrow();
    return version;
  }
}
