import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { type CanActivate, createParamDecorator, type ExecutionContext, HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import { ApiException, invalid } from '../../common/errors';
import { normalizePhone } from '../../common/text';
import { type Db, InjectDb } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { PatientChannel, Visitor } from '../auth/actor';
import {
  CODE_ATTEMPTS,
  CODE_TTL_MIN,
  CODES_PER_CLINIC_DAY,
  CODES_PER_IP_HOUR,
  CODES_PER_PHONE_DAY,
  CODES_PER_PHONE_HOUR,
  RESEND_SEC,
  SESSION,
} from './cabinet.rules';
import type { CodeSentDto } from './cabinet.dto';

/** Номер подтверждён кодом. people — чьи записи этот сеанс может видеть и менять. */
export interface PatientSession extends Visitor {
  phone: string;
  people: string[];
}
type CabinetRequest = FastifyRequest & { patient?: PatientSession };

const sha = (v: string) => createHash('sha256').update(v).digest();
const tooMany = (message: string) => new ApiException('TOO_MANY', message, HttpStatus.TOO_MANY_REQUESTS);
const CALL_US = 'Позвоните в клинику, администратор вас запишет.';

/** ЛК-01: вход по номеру и коду. Паролей и cookie нет. */
@Injectable()
export class CabinetAuthService {
  /** Режим проверки: код виден на экране, поэтому войти можно с любым номером. С настоящими пациентами включать нельзя. */
  readonly testMode = process.env.CABINET_TEST_CODES === '1';

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
  ) {
    if (this.testMode) new Logger('Cabinet').warn('CABINET_TEST_CODES=1: код входа показывается на экране. Не включайте на сервере с настоящими пациентами');
  }

  /** Клиника одна (ADR-0004: сервер стоит в клинике). */
  async clinic(): Promise<{ id: string; phone: string | null; address: string }> {
    return this.db.selectFrom('clinic').select(['id', 'phone', 'address']).orderBy('created_at').limit(1).executeTakeFirstOrThrow();
  }

  /** Ответ одинаковый для знакомого и незнакомого номера: иначе по нему узнают, кто лечится в клинике. */
  async sendCode(raw: string, consent: boolean, ip: string): Promise<CodeSentDto> {
    if (!consent) throw new ApiException('CONSENT_REQUIRED', 'Без согласия на обработку персональных данных записать вас нельзя.', HttpStatus.UNPROCESSABLE_ENTITY);
    const phone = mobile(raw);
    // Отправку SMS добавит блок «Напоминания» вместе с договором с провайдером.
    if (!this.testMode) throw new ApiException('SMS_UNAVAILABLE', `Вход по SMS сейчас не работает. ${CALL_US}`, HttpStatus.SERVICE_UNAVAILABLE);
    const { id: clinicId } = await this.clinic();
    const code = String(randomInt(10_000)).padStart(4, '0');
    await this.db.transaction().execute(async (trx) => {
      // Пределы считаются по одному: параллельные запросы их не обойдут.
      await sql`SELECT pg_advisory_xact_lock(hashtext('cabinet-code'), hashtext(${clinicId}))`.execute(trx);
      const since = (cond: ReturnType<typeof sql<boolean>>) => sql<number>`count(*) FILTER (WHERE ${cond})`;
      const n = await trx
        .selectFrom('cabinet_code')
        .select([
          since(sql<boolean>`phone = ${phone} AND created_at > now() - make_interval(secs => ${RESEND_SEC})`).as('justNow'),
          since(sql<boolean>`phone = ${phone} AND created_at > now() - interval '1 hour'`).as('phoneHour'),
          since(sql<boolean>`phone = ${phone}`).as('phoneDay'),
          since(sql<boolean>`ip = ${ip}::inet AND created_at > now() - interval '1 hour'`).as('ipHour'),
          sql<number>`count(*)`.as('clinicDay'),
        ])
        .where('clinic_id', '=', clinicId)
        .where('created_at', '>', sql<Date>`now() - interval '1 day'`)
        .executeTakeFirstOrThrow();
      if (n.justNow > 0) throw tooMany('Код уже отправлен. Новый можно запросить через минуту.');
      if (n.phoneHour >= CODES_PER_PHONE_HOUR || n.phoneDay >= CODES_PER_PHONE_DAY || n.ipHour >= CODES_PER_IP_HOUR || n.clinicDay >= CODES_PER_CLINIC_DAY) {
        throw tooMany(`Слишком много запросов кода. ${CALL_US}`);
      }
      const { id } = await trx.insertInto('cabinet_code').values({ clinic_id: clinicId, phone, code_hash: sha(''), ip }).returning('id').executeTakeFirstOrThrow();
      await trx.updateTable('cabinet_code').set({ code_hash: sha(id + code) }).where('id', '=', id).execute();
    });
    return { resendInSec: RESEND_SEC, demoCode: code };
  }

  /** Действует только последний код. Попытка засчитывается до проверки: параллельные запросы не обойдут счётчик. */
  async verify(raw: string, code: string, ip: string, channel: PatientChannel = 'site'): Promise<string> {
    const phone = mobile(raw);
    const { id: clinicId } = await this.clinic();
    const expired = new ApiException('CODE_EXPIRED', 'Код устарел или попытки закончились. Запросите новый.', HttpStatus.UNPROCESSABLE_ENTITY);
    const sent = await this.db
      .updateTable('cabinet_code')
      .set({ attempts: sql`attempts + 1` })
      .where('id', '=', (eb) => eb.selectFrom('cabinet_code').select('id').where('clinic_id', '=', clinicId).where('phone', '=', phone).orderBy('created_at', 'desc').limit(1))
      .where('attempts', '<', CODE_ATTEMPTS)
      .where('used_at', 'is', null)
      .where('created_at', '>', sql<Date>`now() - make_interval(mins => ${CODE_TTL_MIN})`)
      .returning(['id', 'code_hash'])
      .executeTakeFirst();
    if (!sent) throw expired;
    if (!timingSafeEqual(sent.code_hash, sha(sent.id + code))) throw new ApiException('WRONG_CODE', 'Код не подошёл. Проверьте SMS и введите ещё раз.', HttpStatus.UNPROCESSABLE_ENTITY);

    const token = randomBytes(32).toString('base64url');
    await this.db.transaction().execute(async (trx) => {
      const used = await trx.updateTable('cabinet_code').set({ used_at: sql<Date>`now()` }).where('id', '=', sent.id).where('used_at', 'is', null).returning('id').executeTakeFirst();
      if (!used) throw expired;
      const { id: sessionId } = await trx.insertInto('cabinet_session').values({ clinic_id: clinicId, phone, token_hash: sha(token), ip, channel }).returning('id').executeTakeFirstOrThrow();
      await this.audit.write(trx, { sessionId, ip }, { action: 'login', entity: 'cabinet_session', entityId: sessionId, summary: `вход в ${channel === 'mobile' ? 'приложение' : 'кабинет'} пациента, согласие на обработку ПДн дано` });
    });
    return token;
  }

  async authenticate(token: string, ip: string): Promise<PatientSession | null> {
    const row = await this.db
      .selectFrom('cabinet_session as s')
      .select(['s.id', 's.clinic_id', 's.phone', 's.channel'])
      .select((eb) => sql<string[]>`array(${eb.selectFrom('cabinet_session_person as p').select('p.patient_id').whereRef('p.session_id', '=', 's.id').orderBy('p.added_at')})`.as('people'))
      .where('s.token_hash', '=', sha(token))
      .where('s.revoked_at', 'is', null)
      .where((eb) =>
        eb.or(
          (['site', 'mobile'] as const).map((c) =>
            eb.and([
              eb('s.channel', '=', c),
              eb('s.last_seen_at', '>', sql<Date>`now() - make_interval(mins => ${SESSION[c].idleMin})`),
              eb('s.created_at', '>', sql<Date>`now() - make_interval(hours => ${SESSION[c].maxHours})`),
            ]),
          ),
        ),
      )
      .executeTakeFirst();
    if (!row) return null;
    await this.db
      .updateTable('cabinet_session')
      .set({ last_seen_at: sql<Date>`now()` })
      .where('id', '=', row.id)
      .where('last_seen_at', '<', sql<Date>`now() - interval '1 minute'`)
      .execute();
    return { sessionId: row.id, clinicId: row.clinic_id, channel: row.channel as PatientChannel, phone: row.phone, people: row.people, ip };
  }

  /** Удаление доступа: закрываются все сеансы номера, на сайте и на всех телефонах. Карточка и визиты остаются в клинике. */
  async deleteAccess(s: PatientSession): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx.updateTable('cabinet_session').set({ revoked_at: sql<Date>`now()` }).where('clinic_id', '=', s.clinicId).where('phone', '=', s.phone).where('revoked_at', 'is', null).execute();
      await this.audit.write(trx, s, { action: 'logout', entity: 'cabinet_session', entityId: s.sessionId, summary: 'пациент удалил доступ: закрыты все сеансы номера' });
    });
  }

  async signOut(s: PatientSession): Promise<void> {
    await this.db.updateTable('cabinet_session').set({ revoked_at: sql<Date>`now()` }).where('id', '=', s.sessionId).execute();
  }
}

function mobile(raw: string): string {
  const phone = normalizePhone(raw);
  if (!phone?.startsWith('+79')) throw invalid('Укажите мобильный номер: на него придёт код.');
  return phone;
}

@Injectable()
export class CabinetGuard implements CanActivate {
  constructor(private readonly auth: CabinetAuthService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<CabinetRequest>();
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    const patient = token ? await this.auth.authenticate(token, req.ip) : null;
    if (!patient) throw new ApiException('SIGN_IN', 'Войдите ещё раз: подтвердите номер телефона.', HttpStatus.UNAUTHORIZED);
    req.patient = patient;
    return true;
  }
}

export const CurrentPatient = createParamDecorator((_: unknown, ctx: ExecutionContext): PatientSession => {
  const { patient } = ctx.switchToHttp().getRequest<CabinetRequest>();
  if (!patient) throw new Error('CurrentPatient на эндпоинте без CabinetGuard');
  return patient;
});
