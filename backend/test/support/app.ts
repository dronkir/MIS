import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe } from 'vitest';
import { createApp } from '../../src/create-app';
import { createDb, type Db } from '../../src/db/database';
import { hashPassword } from '../../src/modules/auth/passwords';
import type { RoleCode } from '../../src/modules/auth/permissions';
import { createTestDatabase } from './database';

export const PASSWORD = 'проверка-2027';
let passwordHash: Promise<string> | undefined;

export interface Reply {
  status: number;
  // Форму ответа проверяют сами тесты.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  cookie?: string;
}

/** Один сотрудник за рабочим местом: помнит cookie, как браузер. */
export class Client {
  cookie?: string;
  constructor(private readonly app: NestFastifyApplication) {}

  async send(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const res = await this.app.inject({
      method,
      url: `/api/v1${path}`,
      headers: { ...(this.cookie && { cookie: this.cookie }), ...headers },
      ...(body !== undefined && { payload: body as object }),
    });
    const set = res.headers['set-cookie'];
    const cookie = Array.isArray(set) ? set[0] : set;
    if (cookie) this.cookie = cookie.includes('Max-Age=0') ? undefined : cookie.split(';')[0];
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined, cookie };
  }
  get = (path: string, headers?: Record<string, string>) => this.send('GET', path, undefined, headers);
  post = (path: string, body?: unknown) => this.send('POST', path, body);
  patch = (path: string, body?: unknown) => this.send('PATCH', path, body);
  put = (path: string, body?: unknown) => this.send('PUT', path, body);
  del = (path: string) => this.send('DELETE', path);
}

export interface TestPerson {
  employeeId: string;
  userId: string;
  login: string;
}

export class TestClinic {
  app!: NestFastifyApplication;
  db!: Db;
  clinicId!: string;
  private seq = 0;

  anonymous = () => new Client(this.app);

  async login(login: string, password = PASSWORD): Promise<Client> {
    const c = this.anonymous();
    const r = await c.post('/auth/login', { login, password });
    if (r.status !== 204) throw new Error(`вход ${login}: ${r.status} ${JSON.stringify(r.body)}`);
    return c;
  }

  /** Сотрудник со входом и постоянным паролем PASSWORD. Имена вымышлены. */
  async person(role: RoleCode, lastName: string): Promise<TestPerson> {
    const n = ++this.seq;
    const login = `user${n}`;
    const specialty = role === 'doctor' ? await this.db.selectFrom('specialty').select('id').where('code', '=', 'therapist').executeTakeFirstOrThrow() : null;
    const e = await this.db
      .insertInto('employee')
      .values({ clinic_id: this.clinicId, last_name: lastName, first_name: 'Тест', position: role, is_doctor: role === 'doctor', specialty_id: specialty?.id, phone: `+7900000${String(n).padStart(4, '0')}` })
      .returning('id')
      .executeTakeFirstOrThrow();
    const u = await this.db
      .insertInto('app_user')
      .values({ employee_id: e.id, login, password_hash: await (passwordHash ??= hashPassword(PASSWORD)), must_change_password: false })
      .returning('id')
      .executeTakeFirstOrThrow();
    const r = await this.db.selectFrom('role').select('id').where('code', '=', role).executeTakeFirstOrThrow();
    await this.db.insertInto('user_role').values({ user_id: u.id, role_id: r.id }).execute();
    return { employeeId: e.id, userId: u.id, login };
  }

  async as(role: RoleCode, lastName = 'Временный'): Promise<Client & { person: TestPerson }> {
    const person = await this.person(role, lastName);
    return Object.assign(await this.login(person.login), { person });
  }
}

/** Набор тестов на настоящем API и своей копии БД. Без DATABASE_URL пропускается. */
export function describeApi(name: string, fn: (clinic: TestClinic) => void): void {
  describe.skipIf(!process.env.DATABASE_URL)(name, () => {
    const clinic = new TestClinic();
    let drop: () => Promise<void>;
    beforeAll(async () => {
      const test = await createTestDatabase();
      drop = test.drop;
      // Подключение API читает адрес при сборке модулей; файл тестов — отдельный процесс.
      process.env.DATABASE_URL = test.url;
      clinic.app = await createApp({ logger: ['error', 'warn'] });
      await clinic.app.init();
      await clinic.app.getHttpAdapter().getInstance().ready();
      clinic.db = createDb(test.url);
      const c = await clinic.db.insertInto('clinic').values({ name: 'Тест', legal_name: 'ООО Тест', inn: '7700000000', address: 'Москва' }).returning('id').executeTakeFirstOrThrow();
      clinic.clinicId = c.id;
      await sql`SELECT open_books(${c.id})`.execute(clinic.db);
    });
    afterAll(async () => {
      await clinic.db?.destroy();
      await clinic.app?.close();
      await drop?.();
    });
    fn(clinic);
  });
}
