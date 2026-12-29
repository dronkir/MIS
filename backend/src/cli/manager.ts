/**
 * Доступ управляющей с консоли сервера. Нужен дважды: при первом запуске, когда входа нет ни у кого,
 * и если единственная управляющая забыла пароль.
 *
 *   node dist/cli/manager.js create "Фамилия Имя Отчество" логин телефон "Клиника" "ООО Юрлицо" ИНН "Адрес"
 *   node dist/cli/manager.js reset логин
 */
import { sql } from 'kysely';
import { normalizePhone } from '../common/text';
import { createDb, type Db } from '../db/database';
import { AuditService } from '../modules/audit/audit.service';
import { hashPassword, temporaryPassword } from '../modules/auth/passwords';

export async function createFirstManager(db: Db, args: string[]): Promise<string> {
  const [fio, login, phoneRaw, clinicName, legalName, inn, address] = args;
  if (!fio || !login || !phoneRaw || !clinicName || !legalName || !inn || !address) throw new Error('Не хватает данных: смотрите подсказку в начале файла manager.ts');
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/i.test(login)) throw new Error('Логин: от 3 до 32 знаков, латинские буквы, цифры, точка, дефис');
  const [last_name, first_name, ...rest] = fio.trim().split(/\s+/);
  if (!last_name || !first_name) throw new Error('Укажите фамилию и имя');
  const phone = normalizePhone(phoneRaw);
  if (!phone) throw new Error('Проверьте телефон');
  const password = temporaryPassword();
  const password_hash = await hashPassword(password);

  await db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext('first_manager'))`.execute(trx);
    if (await trx.selectFrom('app_user').select('id').executeTakeFirst()) throw new Error('Пользователи уже есть. Забыт пароль: команда reset');
    let clinic = await trx.selectFrom('clinic').select('id').executeTakeFirst();
    if (!clinic) {
      clinic = await trx.insertInto('clinic').values({ name: clinicName, legal_name: legalName, inn, address }).returning('id').executeTakeFirstOrThrow();
      // Без кабинета врачу нельзя поставить смену, а экрана кабинетов пока нет.
      await trx.insertInto('room').values([1, 2].map((n) => ({ clinic_id: clinic!.id, code: String(n), name: `Кабинет ${n}`, sort_order: n }))).execute();
      // Счета, основной склад и склады кабинетов: после кабинетов.
      await sql`SELECT open_books(${clinic.id})`.execute(trx);
    }
    const employee = await trx
      .insertInto('employee')
      .values({ clinic_id: clinic.id, last_name, first_name, middle_name: rest.join(' ') || null, position: 'manager', phone })
      .returning('id')
      .executeTakeFirstOrThrow();
    const user = await trx.insertInto('app_user').values({ employee_id: employee.id, login: login.toLowerCase(), password_hash }).returning('id').executeTakeFirstOrThrow();
    await trx
      .insertInto('user_role')
      .columns(['user_id', 'role_id'])
      .expression((eb) => eb.selectFrom('role').select([sql<string>`${user.id}::uuid`.as('user_id'), 'id']).where('code', '=', 'manager'))
      .execute();
    await new AuditService(db).write(trx, {}, { action: 'create', entity: 'employee', entityId: employee.id, summary: 'первый управляющий создан с консоли сервера' });
  });
  return password;
}

export async function resetFromConsole(db: Db, login: string | undefined): Promise<string> {
  if (!login) throw new Error('Укажите логин');
  const password = temporaryPassword();
  const password_hash = await hashPassword(password);
  await db.transaction().execute(async (trx) => {
    const user = await trx
      .updateTable('app_user')
      .set({ password_hash, must_change_password: true, failed_logins: 0, locked_until: null })
      .where(sql`lower(login)`, '=', login.toLowerCase())
      .where('is_blocked', '=', false)
      .returning(['id', 'employee_id'])
      .executeTakeFirst();
    if (!user) throw new Error('Такого логина нет или вход заблокирован');
    await trx.updateTable('user_session').set({ revoked_at: sql<Date>`now()` }).where('user_id', '=', user.id).where('revoked_at', 'is', null).execute();
    await new AuditService(db).write(trx, {}, { action: 'reset_password', entity: 'employee', entityId: user.employee_id, summary: 'пароль сброшен с консоли сервера' });
  });
  return password;
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  const db = createDb();
  try {
    if (command !== 'create' && command !== 'reset') throw new Error('Команда: create или reset');
    const password = command === 'create' ? await createFirstManager(db, args) : await resetFromConsole(db, args[0]);
    console.log(`Временный пароль: ${password}\nПри первом входе система попросит задать свой.`);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  } finally {
    await db.destroy();
  }
}

if (require.main === module) void main();
