import { Injectable, Module } from '@nestjs/common';
import { sql } from 'kysely';
import { type Db, InjectDb } from '../../db/database';

/** Состояние шлюза пишет worker, читает api. Молчит дольше двух минут — связи нет. */
@Injectable()
export class GatewayStatus {
  constructor(@InjectDb() private readonly db: Db) {}

  async read(): Promise<{ name: string; online: boolean } | null> {
    const s = await this.db
      .selectFrom('gateway_status')
      .select(['name', 'online', sql<boolean>`checked_at > now() - interval '2 minutes'`.as('fresh')])
      .where('channel', '=', 'sms')
      .executeTakeFirst();
    return s ? { name: s.name, online: s.online && s.fresh } : null;
  }

  async report(name: string, online: boolean): Promise<void> {
    await this.db
      .insertInto('gateway_status')
      .values({ channel: 'sms', name, online })
      .onConflict((c) => c.column('channel').doUpdateSet({ name, online, checked_at: sql<Date>`now()` }))
      .execute();
  }
}

/** Отдельно от NotificationsModule: строку состояния собирает «Касса». */
@Module({ providers: [GatewayStatus], exports: [GatewayStatus] })
export class GatewayStatusModule {}
