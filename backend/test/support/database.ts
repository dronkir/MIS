import { randomBytes } from 'node:crypto';
import pg from 'pg';

/** Тесты подменяют DATABASE_URL на свою копию, поэтому служебный адрес запоминаем сразу. */
const ADMIN_URL = process.env.DATABASE_URL;

export const TEMPLATE = 'minimis_test_template';

export function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

async function asAdmin(sql: string): Promise<void> {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  // Копирование шаблона требует, чтобы к нему никто не был подключён: файлы тестов идут параллельно.
  await admin.query(`SELECT pg_advisory_lock(hashtext('minimis_test_template'))`);
  try {
    await admin.query(sql);
  } finally {
    await admin.end();
  }
}

export async function createTestDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const name = `minimis_test_${randomBytes(6).toString('hex')}`;
  await asAdmin(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE}`);
  return { url: withDatabase(ADMIN_URL!, name), drop: () => asAdmin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`) };
}
