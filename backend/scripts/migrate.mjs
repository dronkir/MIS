// Минимальный раннер SQL-миграций: применяет backend/migrations/*.sql по порядку, один раз каждую.
// Миграции только вперёд; откат — новой миграцией. Каждая миграция в своей транзакции.
// Применённую миграцию менять нельзя: раннер сверяет контрольную сумму и останавливается.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const dir = fileURLToPath(new URL('../migrations/', import.meta.url));

export async function migrate(connectionString, log = console.log) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query(`SELECT pg_advisory_lock(hashtext('minimis_migrate'))`);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migration (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    await client.query('ALTER TABLE schema_migration ADD COLUMN IF NOT EXISTS checksum text');
    const done = new Map((await client.query('SELECT name, checksum FROM schema_migration')).rows.map((r) => [r.name, r.checksum]));
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      const sql = await readFile(join(dir, f), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      if (done.has(f)) {
        const known = done.get(f);
        // Стенды, созданные до контрольных сумм: запоминаем текущую.
        if (known === null) await client.query('UPDATE schema_migration SET checksum = $2 WHERE name = $1', [f, checksum]);
        else if (known !== checksum) throw new Error(`migration ${f} was changed after it had been applied: write a new migration instead`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migration (name, checksum) VALUES ($1, $2)', [f, checksum]);
        await client.query('COMMIT');
        log(`applied ${f}`);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${f} failed: ${e.message}`);
      }
    }
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await migrate(process.env.DATABASE_URL);
