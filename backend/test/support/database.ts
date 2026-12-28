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

async function asAdmin(run: string | ((admin: pg.Client) => Promise<unknown>)): Promise<void> {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  // Копирование шаблона требует, чтобы к нему никто не был подключён: файлы тестов идут параллельно.
  await admin.query(`SELECT pg_advisory_lock(hashtext('minimis_test_template'))`);
  try {
    await (typeof run === 'string' ? admin.query(run) : run(admin));
  } finally {
    await admin.end();
  }
}

/**
 * pool.end() возвращается раньше, чем сервер закрыл соединения. Удаление с FORCE обрывает их,
 * и тестовый процесс падает с ошибкой, хотя все проверки прошли. Поэтому сначала ждём, пока они закроются.
 */
async function dropDatabase(admin: pg.Client, name: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const { rows } = await admin.query('SELECT 1 FROM pg_stat_activity WHERE datname = $1 LIMIT 1', [name]);
    if (rows.length === 0) break;
    await new Promise((done) => setTimeout(done, 20));
  }
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}

export async function createTestDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const name = `minimis_test_${randomBytes(6).toString('hex')}`;
  await asAdmin(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE}`);
  return { url: withDatabase(ADMIN_URL!, name), drop: () => asAdmin((admin) => dropDatabase(admin, name)) };
}
