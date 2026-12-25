import { createHash, randomBytes } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, invalid } from '../../common/errors';
import { shortNameOf } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { Actor } from './actor';
import { hashPassword, passwordProblem, verifyPassword } from './passwords';
import type { Permission, RoleCode } from './permissions';

/** НФ-06: автовыход после 15 минут бездействия, проверяется на сервере. */
const IDLE_MINUTES = 15;
const MAX_ATTEMPTS = 5;
/** Пауза, а не вечная блокировка: иначе пятью ошибками можно оставить клинику без управляющей. */
const LOCK_MINUTES = 15;

const tokenHash = (token: string) => createHash('sha256').update(token).digest();
const minutes = (n: number) => sql<Date>`now() + make_interval(mins => ${n})`;

export interface Client {
  ip: string;
  userAgent?: string;
}

@Injectable()
export class AuthService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async login(login: string, password: string, client: Client): Promise<string> {
    const wrong = new ApiException('LOGIN_FAILED', 'Неверный логин или пароль.', HttpStatus.UNAUTHORIZED);
    const user = await this.db
      .selectFrom('app_user')
      .select(['id', 'password_hash', 'is_blocked'])
      .where(sql`lower(login)`, '=', login.trim().toLowerCase())
      .executeTakeFirst();

    // Попытка засчитывается до проверки пароля: параллельные запросы не обойдут счётчик.
    const attempt =
      user &&
      (await this.db
        .updateTable('app_user')
        .set({
          failed_logins: sql`CASE WHEN locked_until IS NULL THEN failed_logins + 1 ELSE 1 END`,
          locked_until: sql`CASE WHEN locked_until IS NULL AND failed_logins + 1 >= ${MAX_ATTEMPTS} THEN ${minutes(LOCK_MINUTES)} END`,
        })
        .where('id', '=', user.id)
        .where((eb) => eb.or([eb('locked_until', 'is', null), eb('locked_until', '<=', sql<Date>`now()`)]))
        .returning('locked_until')
        .executeTakeFirst());

    if (user && !attempt) {
      throw new ApiException('LOGIN_LOCKED', `Слишком много неверных попыток. Вход откроется в течение ${LOCK_MINUTES} минут.`, HttpStatus.TOO_MANY_REQUESTS);
    }

    if (!(await verifyPassword(user?.password_hash, password)) || !user) {
      await this.db.transaction().execute((trx) =>
        this.audit.write(trx, { userId: user?.id, ip: client.ip }, {
          action: 'login_failed',
          entity: 'app_user',
          entityId: user?.id,
          summary: attempt?.locked_until ? `вход закрыт на ${LOCK_MINUTES} минут: ${MAX_ATTEMPTS} неверных паролей` : 'неверный логин или пароль',
        }),
      );
      throw wrong;
    }

    const token = randomBytes(32).toString('base64url');
    await this.db.transaction().execute(async (trx) => {
      const fresh = await trx
        .updateTable('app_user')
        .set({ failed_logins: 0, locked_until: null, last_login_at: sql<Date>`now()` })
        .where('id', '=', user.id)
        // Пока считался хэш, вход могли закрыть или сбросить пароль.
        .where('is_blocked', '=', false)
        .where('password_hash', '=', user.password_hash)
        .returning('id')
        .executeTakeFirst();
      if (!fresh) return;
      const session = await trx
        .insertInto('user_session')
        .values({ user_id: user.id, token_hash: tokenHash(token), ip: client.ip, user_agent: client.userAgent?.slice(0, 300) })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.write(trx, { userId: user.id, sessionId: session.id, ip: client.ip }, { action: 'login', entity: 'app_user', entityId: user.id });
      return session;
    }).then((session) => {
      // Причину узнаёт только тот, кто знает пароль.
      if (!session) throw new ApiException('LOGIN_BLOCKED', 'Вход закрыт. Обратитесь к управляющей.', HttpStatus.FORBIDDEN);
    });
    return token;
  }

  /** null — сессии нет, она истекла, отозвана или вход заблокирован. */
  async authenticate(token: string, ip: string, active: boolean): Promise<Actor | null> {
    const alive = sql<boolean>`s.revoked_at IS NULL AND NOT u.is_blocked AND s.last_seen_at > now() - make_interval(mins => ${IDLE_MINUTES})`;
    const row = await this.db
      .selectFrom('user_session as s')
      .innerJoin('app_user as u', 'u.id', 's.user_id')
      .innerJoin('employee as e', 'e.id', 'u.employee_id')
      .select((eb) => [
        's.id as sessionId',
        'u.id as userId',
        'u.login',
        'u.must_change_password as mustChangePassword',
        'e.id as employeeId',
        'e.clinic_id as clinicId',
        'e.last_name',
        'e.first_name',
        'e.middle_name',
        'e.is_doctor',
        sql<string[]>`array(${eb.selectFrom('user_role as ur').innerJoin('role as r', 'r.id', 'ur.role_id').select('r.code').whereRef('ur.user_id', '=', 'u.id').orderBy('r.code')})`.as('roles'),
        sql<string[]>`array(${eb.selectFrom('user_role as ur').innerJoin('role_permission as p', 'p.role_id', 'ur.role_id').select('p.permission').distinct().whereRef('ur.user_id', '=', 'u.id').orderBy('p.permission')})`.as('permissions'),
      ])
      .where('s.token_hash', '=', tokenHash(token))
      .where(alive)
      .executeTakeFirst();
    if (!row) return null;

    if (active) {
      // Не чаще раза в минуту: иначе каждый запрос экрана пишет в БД.
      await this.db
        .updateTable('user_session')
        .set({ last_seen_at: sql<Date>`now()` })
        .where('id', '=', row.sessionId)
        .where('last_seen_at', '<', sql<Date>`now() - interval '1 minute'`)
        .execute();
    }
    return {
      userId: row.userId,
      sessionId: row.sessionId,
      employeeId: row.employeeId,
      clinicId: row.clinicId,
      login: row.login,
      name: shortNameOf(row),
      doctorId: row.is_doctor ? row.employeeId : null,
      roles: row.roles as RoleCode[],
      permissions: row.permissions as Permission[],
      mustChangePassword: row.mustChangePassword,
      ip,
    };
  }

  async logout(actor: Actor): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx.updateTable('user_session').set({ revoked_at: sql<Date>`now()` }).where('id', '=', actor.sessionId).execute();
      await this.audit.write(trx, actor, { action: 'logout', entity: 'app_user', entityId: actor.userId });
    });
  }

  async changePassword(actor: Actor, current: string, next: string): Promise<void> {
    const user = await this.db.selectFrom('app_user').select('password_hash').where('id', '=', actor.userId).executeTakeFirstOrThrow();
    if (!(await verifyPassword(user.password_hash, current))) throw invalid('Текущий пароль неверный.');
    const problem = current === next ? 'Новый пароль должен отличаться от текущего.' : passwordProblem(next, actor.login);
    if (problem) throw invalid(problem);
    const password_hash = await hashPassword(next);
    await this.db.transaction().execute(async (trx) => {
      const changed = await trx
        .updateTable('app_user')
        .set({ password_hash, must_change_password: false, updated_at: sql<Date>`now()` })
        .where('id', '=', actor.userId)
        .where('password_hash', '=', user.password_hash)
        .returning('id')
        .executeTakeFirst();
      if (!changed) throw new ApiException('CONFLICT', 'Пароль только что сменили. Войдите заново.');
      await this.revokeSessions(trx, actor.userId, actor.sessionId);
      await this.audit.write(trx, actor, { action: 'password_change', entity: 'app_user', entityId: actor.userId });
    });
  }

  /** Закрывает открытые сеансы пользователя: блокировка, сброс пароля, смена ролей, увольнение. */
  async revokeSessions(trx: Trx, userId: string, exceptSessionId?: string): Promise<void> {
    await trx
      .updateTable('user_session')
      .set({ revoked_at: sql<Date>`now()` })
      .where('user_id', '=', userId)
      .where('revoked_at', 'is', null)
      .$if(Boolean(exceptSessionId), (q) => q.where('id', '<>', exceptSessionId!))
      .execute();
  }
}
