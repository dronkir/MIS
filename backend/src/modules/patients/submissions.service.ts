import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { normalizePhone } from '../../common/text';
import type { Trx } from '../../db/database';
import type { Json } from '../../db/schema';
import type { Actor } from '../auth/actor';
import { type PatientDataDto, type ReviewSubmissionDto, SUBMISSION_FIELDS, type SubmissionDto } from './patients.dto';
import { PatientsService } from './patients.service';

/**
 * Данные, которые пациент ввёл сам, попадают в карточку только после проверки администратором
 * (ревью архитектора 21.12, п. 9.3).
 */
@Injectable()
export class SubmissionsService {
  constructor(private readonly patients: PatientsService) {}

  /** Для будущего фасада киоска и приложения: он опознаёт пациента и проверяет PatientDataDto. */
  async submit(trx: Trx, patientId: string, channel: SubmissionDto['channel'], data: PatientDataDto): Promise<void> {
    const payload = Object.fromEntries(SUBMISSION_FIELDS.filter((k) => data[k] !== undefined).map((k) => [k, data[k]]));
    if (data.phone !== undefined) {
      const phone = normalizePhone(data.phone);
      if (!phone) throw invalid('Телефон: 10 цифр после +7, например +7 900 000-12-34');
      payload.phone = phone;
    }
    if (Object.keys(payload).length === 0) throw invalid('Заполните хотя бы одно поле.');
    // Две отправки подряд: вторая ждёт первую и заменяет её.
    await trx.selectFrom('patient').select('id').where('id', '=', patientId).forUpdate().executeTakeFirstOrThrow();
    await trx.updateTable('patient_submission').set({ status: 'superseded' }).where('patient_id', '=', patientId).where('status', '=', 'new').execute();
    await trx.insertInto('patient_submission').values({ patient_id: patientId, channel, payload: JSON.stringify(payload) as unknown as Json }).execute();
  }

  review(actor: Actor, patientId: string, id: string, { accept, note }: ReviewSubmissionDto): Promise<void> {
    return this.patients.change(actor, patientId, async (trx, p) => {
      const s = await trx.selectFrom('patient_submission').select(['payload', 'status']).where('id', '=', id).where('patient_id', '=', patientId).executeTakeFirst();
      if (!s) throw notFound('Данные пациента не найдены.');
      if (s.status === 'superseded') throw new ApiException('VERSION_CONFLICT', 'Пациент отправил новые данные. Обновите экран.');
      if (s.status !== 'new') throw new ApiException('INVALID_STATUS', 'Эти данные уже проверил другой сотрудник. Обновите экран.');
      const data = s.payload as unknown as PatientDataDto;
      if (accept.some((k) => data[k] === undefined)) throw invalid('Пациент не заполнял это поле.');
      if (accept.length === 0 && !note) throw invalid('Укажите, почему данные отклонены.');

      await trx
        .updateTable('patient_submission')
        .set({ status: 'reviewed', accepted_fields: accept, reviewed_by: actor.userId, reviewed_at: sql<Date>`now()`, review_note: note ?? null })
        .where('id', '=', id)
        .execute();
      if (accept.length === 0) await this.patients.log(trx, actor, patientId, 'update', 'данные от пациента отклонены', undefined, id);
      else await this.patients.applyData(trx, actor, p, Object.fromEntries(accept.map((k) => [k, data[k]])), 'принято от пациента');
    });
  }
}
