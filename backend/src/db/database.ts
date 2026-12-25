import { Global, Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Kysely, PostgresDialect, type Transaction } from 'kysely';
import { Pool, types } from 'pg';
import type { DB } from './schema';

// Деньги и счётчики — bigint. Копейки укладываются в безопасные целые JS (до 90 трлн ₽).
types.setTypeParser(types.builtins.INT8, (v) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new RangeError(`bigint вне безопасного диапазона: ${v}`);
  return n;
});
// date — это день без времени: в Date он сдвинулся бы на часовой пояс сервера.
types.setTypeParser(types.builtins.DATE, (v) => v);

export type Db = Kysely<DB>;
export type Trx = Transaction<DB>;

const DB_TOKEN = Symbol('Db');
/** Внедряет подключение: `constructor(@InjectDb() private readonly db: Db)`. */
export const InjectDb = () => Inject(DB_TOKEN);

/** Соединение открывается при первом запросе, поэтому сборка OpenAPI работает без БД. */
export function createDb(connectionString = process.env.DATABASE_URL): Db {
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString, max: 10 }) }) });
}

@Injectable()
class DbLifecycle implements OnApplicationShutdown {
  constructor(@InjectDb() private readonly db: Db) {}
  async onApplicationShutdown(): Promise<void> {
    await this.db.destroy();
  }
}

@Global()
@Module({
  providers: [{ provide: DB_TOKEN, useFactory: () => createDb() }, DbLifecycle],
  exports: [DB_TOKEN],
})
export class DbModule {}
