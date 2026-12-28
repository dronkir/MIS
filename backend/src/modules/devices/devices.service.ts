import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ApiException, notFound } from '../../common/errors';
import { type Db, InjectDb, type Trx } from '../../db/database';
import { AuditService } from '../audit/audit.service';
import type { Actor, Device } from '../auth/actor';
import type { ConnectCodeDto, DeviceDto, DeviceKind, NewDeviceDto } from './devices.dto';

const CODE_TTL_MIN = 10;
/** Столько неверных вводов гасят все ждущие коды: перебрать шесть цифр за это время нельзя. */
const CODE_FAILURES = 10;
/** Экран спрашивает данные каждые несколько секунд: дольше молчит только выключенный. */
const ONLINE_MIN = 3;

const KIND_LABEL: Record<DeviceKind, string> = { board: 'табло', kiosk: 'киоск' };
const sha = (v: string) => createHash('sha256').update(v).digest();
const now = sql<Date>`now()`;

/**
 * Экраны в холле без сотрудника (ТБЛ-08): управляющая заводит устройство и получает код,
 * на устройстве его вводят один раз. Токен открывает только эндпоинты с @AllowDevice своего вида.
 */
@Injectable()
export class DevicesService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async list(actor: Actor): Promise<DeviceDto[]> {
    const rows = await this.db
      .selectFrom('device')
      .select(['id', 'kind', 'name', 'connected_at', 'last_seen_at'])
      .select([
        sql<boolean>`token_hash IS NOT NULL`.as('connected'),
        sql<boolean>`token_hash IS NOT NULL AND last_seen_at > now() - make_interval(mins => ${ONLINE_MIN})`.as('online'),
      ])
      .where('clinic_id', '=', actor.clinicId)
      .where('revoked_at', 'is', null)
      .orderBy('created_at')
      .execute();
    return rows.map((d) => ({
      id: d.id,
      kind: d.kind as DeviceKind,
      name: d.name,
      connected: d.connected,
      online: d.online,
      connectedAt: d.connected_at?.toISOString(),
      lastSeenAt: d.last_seen_at?.toISOString(),
    }));
  }

  create(actor: Actor, input: NewDeviceDto): Promise<ConnectCodeDto> {
    return this.db.transaction().execute(async (trx) => {
      const { id } = await trx.insertInto('device').values({ clinic_id: actor.clinicId, kind: input.kind, name: input.name, created_by: actor.userId }).returning('id').executeTakeFirstOrThrow();
      const code = await this.issue(trx, id);
      await this.log(trx, actor, id, 'create', `добавлено устройство «${input.name}» (${KIND_LABEL[input.kind]})`);
      return code;
    });
  }

  /** Подключить заново: например, на телевизоре очистили браузер. До ввода кода прежнее подключение работает. */
  newCode(actor: Actor, id: string): Promise<ConnectCodeDto> {
    return this.db.transaction().execute(async (trx) => {
      const d = await this.lock(trx, actor, id);
      const code = await this.issue(trx, id);
      await this.log(trx, actor, id, 'update', `выдан код подключения для «${d.name}»`);
      return code;
    });
  }

  revoke(actor: Actor, id: string): Promise<void> {
    return this.db.transaction().execute(async (trx) => {
      const d = await this.lock(trx, actor, id);
      await trx
        .updateTable('device')
        .set({ revoked_at: now, revoked_by: actor.userId, token_hash: null, code_hash: null, code_expires_at: null })
        .where('id', '=', id)
        .execute();
      await this.log(trx, actor, id, 'delete', `устройство «${d.name}» отключено`);
    });
  }

  /** Код вводят на самом устройстве. Возвращает токен, второй раз его узнать нельзя. */
  async connect(code: string, ip: string): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    const connected = await this.db.transaction().execute(async (trx) => {
      // Блокировка строк не даёт параллельным запросам обойти счётчик ошибок.
      const waiting = await trx
        .selectFrom('device')
        .select(['id', 'name', 'code_hash'])
        .where('code_expires_at', '>', now)
        .where('code_failures', '<', CODE_FAILURES)
        .orderBy('id')
        .forUpdate()
        .execute();
      const device = waiting.find((d) => timingSafeEqual(d.code_hash!, sha(d.id + code)));
      if (!device) {
        if (waiting.length > 0) {
          await trx
            .updateTable('device')
            .set({ code_failures: sql`code_failures + 1` })
            .where('id', 'in', waiting.map((d) => d.id))
            .execute();
        }
        return false;
      }
      await trx
        .updateTable('device')
        .set({ token_hash: sha(token), code_hash: null, code_expires_at: null, connected_at: now, last_seen_at: now })
        .where('id', '=', device.id)
        .execute();
      await this.log(trx, { sessionId: device.id, ip }, device.id, 'login', `устройство «${device.name}» подключено`);
      return true;
    });
    // Отказ — после фиксации: исключение внутри транзакции откатило бы и счётчик.
    if (!connected) throw new ApiException('WRONG_CODE', 'Код не подошёл или устарел. Проверьте цифры или получите новый код в разделе «Устройства».', HttpStatus.UNPROCESSABLE_ENTITY);
    return token;
  }

  async authenticate(token: string, ip: string): Promise<Device | null> {
    const d = await this.db.selectFrom('device').select(['id', 'clinic_id', 'kind', 'name']).where('token_hash', '=', sha(token)).where('revoked_at', 'is', null).executeTakeFirst();
    if (!d) return null;
    await this.db
      .updateTable('device')
      .set({ last_seen_at: now })
      .where('id', '=', d.id)
      .where('last_seen_at', '<', sql<Date>`now() - interval '1 minute'`)
      .execute();
    return { sessionId: d.id, clinicId: d.clinic_id, kind: d.kind as DeviceKind, name: d.name, ip };
  }

  // ------------------------------------------------------------- внутреннее

  private async issue(trx: Trx, id: string): Promise<ConnectCodeDto> {
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    await trx
      .updateTable('device')
      .set({ code_hash: sha(id + code), code_expires_at: sql<Date>`now() + make_interval(mins => ${CODE_TTL_MIN})`, code_failures: 0 })
      .where('id', '=', id)
      .execute();
    return { id, code, validMin: CODE_TTL_MIN };
  }

  private async lock(trx: Trx, actor: Actor, id: string): Promise<{ name: string }> {
    const d = await trx.selectFrom('device').select('name').where('id', '=', id).where('clinic_id', '=', actor.clinicId).where('revoked_at', 'is', null).forUpdate().executeTakeFirst();
    if (!d) throw notFound('Устройство не найдено или уже отключено.');
    return d;
  }

  private log(trx: Trx, by: { userId?: string; sessionId: string; ip: string }, id: string, action: string, summary: string): Promise<void> {
    return this.audit.write(trx, by, { action, entity: 'device', entityId: id, summary });
  }
}
