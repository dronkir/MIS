import pg from 'pg';
import { migrate } from '../../scripts/migrate.mjs';
import { TEMPLATE, withDatabase } from './database';

/** Один раз за прогон: чистая БД со всеми миграциями. Каждый файл тестов получает свою копию. */
export default async function setup(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.warn('DATABASE_URL не задан: тесты API на PostgreSQL пропущены');
    return;
  }
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${TEMPLATE} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEMPLATE}`);
  await admin.end();
  await migrate(withDatabase(url, TEMPLATE), () => undefined);
}
