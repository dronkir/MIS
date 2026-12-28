import { HttpStatus, Injectable } from '@nestjs/common';
import { type Selectable, sql } from 'kysely';
import { ApiException, invalid, notFound } from '../../common/errors';
import { clinicToday, fullNameOf, normalizePhone, shortNameOf } from '../../common/text';
import { type Db, InjectDb, type Trx } from '../../db/database';
import type { AppUser, Employee, Json } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import type { Actor, ClinicScope } from '../auth/actor';
import { AuthService } from '../auth/auth.service';
import { hashPassword, temporaryPassword } from '../auth/passwords';
import type { RoleCode } from '../auth/permissions';
import { ShiftsService } from '../roster/shifts.service';
import { DoctorWorkload } from './doctor-workload';
import type {
  AccessInputDto,
  CreatedEmployeeDto,
  CreateEmployeeDto,
  CreateUserDto,
  DoctorDto,
  EmployeeDto,
  EmployeeInputDto,
  IssuedPasswordDto,
  Position,
  StaffEventDto,
  UserDto,
} from './staff.dto';

type EmployeeRow = Selectable<Employee>;
type UserRow = Selectable<AppUser>;

const LABELS = {
  last_name: 'фамилия',
  first_name: 'имя',
  middle_name: 'отчество',
  position: 'должность',
  job_title: 'название должности',
  phone: 'телефон',
  email: 'почта',
  specialty_id: 'специализация',
  practice_since: 'начало практики',
  bio: 'описание',
} as const satisfies Partial<Record<keyof EmployeeRow, string>>;

const now = sql<Date>`now()`;
const opt = <T>(v: T | null): T | undefined => v ?? undefined;

/** Сотрудники и пользователи (СОТ, АДМ-01). Ничего не удаляется: увольнение и блокировка обратимы. */
@Injectable()
export class StaffService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly workload: DoctorWorkload,
    private readonly shifts: ShiftsService,
  ) {}

  // ---------------------------------------------------------------- чтение

  /** Внутри чужой транзакции передайте её вторым аргументом. */
  async employees(actor: Actor, db: Db = this.db): Promise<EmployeeDto[]> {
    const rows = await db
      .selectFrom('employee as e')
      .leftJoin('specialty as s', 's.id', 'e.specialty_id')
      .selectAll('e')
      .select('s.name as specialty')
      .where('e.clinic_id', '=', actor.clinicId)
      .orderBy('e.last_name')
      .orderBy('e.first_name')
      .execute();
    return rows.map((e) => ({
      id: e.id,
      lastName: e.last_name,
      firstName: e.first_name,
      middleName: e.middle_name ?? '',
      position: e.position as Position,
      jobTitle: opt(e.job_title),
      phone: e.phone ?? '',
      email: opt(e.email),
      specialty: opt(e.specialty),
      practiceSince: opt(e.practice_since),
      bio: opt(e.bio),
      dismissedAt: opt(e.fired_at as string | null),
      dismissReason: opt(e.dismiss_reason),
    }));
  }

  async users(actor: Actor): Promise<UserDto[]> {
    const rows = await this.db
      .selectFrom('app_user as u')
      .innerJoin('employee as e', 'e.id', 'u.employee_id')
      .select(['u.id', 'u.employee_id', 'u.login', 'u.is_blocked', 'u.block_reason', 'u.must_change_password', 'u.last_login_at'])
      .select((eb) =>
        sql<string[]>`array(${eb.selectFrom('user_role as ur').innerJoin('role as r', 'r.id', 'ur.role_id').select('r.code').whereRef('ur.user_id', '=', 'u.id').orderBy('r.name')})`.as('roles'),
      )
      .where('e.clinic_id', '=', actor.clinicId)
      .orderBy('u.login')
      .execute();
    return rows.map((u) => ({
      id: u.id,
      employeeId: u.employee_id,
      login: u.login,
      roles: u.roles as RoleCode[],
      blocked: u.is_blocked,
      blockReason: opt(u.block_reason),
      mustChangePassword: u.must_change_password,
      lastLoginAt: u.last_login_at?.toISOString(),
    }));
  }

  /** СОТ-08: кто и когда менял данные, роли и вход. Источник — общий журнал действий. */
  async events(actor: Actor, limit: number): Promise<StaffEventDto[]> {
    const rows = await this.db
      .selectFrom('audit_log as a')
      .innerJoin('employee as target', (j) => j.on(sql<boolean>`target.id::text = a.entity_id`))
      .leftJoin('app_user as u', 'u.id', 'a.user_id')
      .leftJoin('employee as e', 'e.id', 'u.employee_id')
      .select(['a.id', 'a.entity_id', 'a.at', 'a.summary', 'e.last_name', 'e.first_name', 'e.middle_name'])
      .where('a.entity', '=', 'employee')
      .where('a.summary', 'is not', null)
      .where('target.clinic_id', '=', actor.clinicId)
      .orderBy('a.id', 'desc')
      .limit(limit)
      .execute();
    return rows.map((r) => ({
      id: String(r.id),
      employeeId: r.entity_id!,
      at: r.at.toISOString(),
      who: r.last_name ? shortNameOf({ last_name: r.last_name, first_name: r.first_name!, middle_name: r.middle_name }) : 'Система',
      text: r.summary!,
    }));
  }

  /** Врач своей клиники для листа ожидания. undefined — такого врача нет. */
  async doctor(trx: Trx, actor: Actor, id: string): Promise<{ specialty: string; dismissed: boolean } | undefined> {
    const e = await trx
      .selectFrom('employee as e')
      .innerJoin('specialty as s', 's.id', 'e.specialty_id')
      .select(['s.name', 'e.fired_at'])
      .where('e.id', '=', id)
      .where('e.clinic_id', '=', actor.clinicId)
      .where('e.is_doctor', '=', true)
      .executeTakeFirst();
    return e && { specialty: e.name, dismissed: e.fired_at !== null };
  }

  /** Справочник врачей для всех ролей: без телефонов и почты (СОТ-01). Уволенные остаются ради истории. */
  async doctors(actor: ClinicScope): Promise<DoctorDto[]> {
    const rows = await this.db
      .selectFrom('employee as e')
      .leftJoin('specialty as s', 's.id', 'e.specialty_id')
      .select(['e.id', 'e.last_name', 'e.first_name', 'e.middle_name', 'e.practice_since', 'e.bio', 'e.fired_at', 's.name as specialty'])
      .where('e.clinic_id', '=', actor.clinicId)
      .where('e.is_doctor', '=', true)
      .orderBy('e.last_name')
      .execute();
    return rows.map((e) => ({
      id: e.id,
      fullName: fullNameOf(e),
      shortName: shortNameOf(e),
      specialty: e.specialty ?? '',
      practiceSince: opt(e.practice_since),
      bio: opt(e.bio),
      dismissed: e.fired_at !== null,
    }));
  }

  // ------------------------------------------------------------- сотрудники

  createEmployee(actor: Actor, input: CreateEmployeeDto): Promise<CreatedEmployeeDto> {
    return this.change(actor, async (trx) => {
      const values = await this.employeeValues(trx, actor, input);
      const { id } = await trx
        .insertInto('employee')
        .values({ ...values, clinic_id: actor.clinicId, hired_at: await clinicToday(trx, actor.clinicId) })
        .returning('id')
        .executeTakeFirstOrThrow();
      const issued = input.access && (await this.insertUser(trx, id, values.position, input.access));
      await this.log(trx, actor, id, 'create', 'сотрудник добавлен');
      if (issued) await this.log(trx, actor, id, 'create', issued.summary);
      return { id, issued: issued?.password };
    });
  }

  updateEmployee(actor: Actor, id: string, input: EmployeeInputDto): Promise<void> {
    return this.change(actor, async (trx) => {
      const before = await this.workingEmployee(trx, actor, id);
      const after = await this.employeeValues(trx, actor, input, id);
      if (before.position === 'doctor' && after.position !== 'doctor') {
        if (await this.workload.hasHistory(trx, id)) throw new ApiException('HAS_HISTORY', 'У врача есть смены или приёмы: сменить должность нельзя.');
        const account = await this.userOf(trx, id);
        if (account && (await this.rolesOf(trx, account.id)).some((r) => r.code === 'doctor')) {
          throw invalid('Сначала снимите роль «Врач» на вкладке «Пользователи».');
        }
      }
      const changed = (Object.keys(LABELS) as (keyof typeof LABELS)[]).filter((k) => before[k] !== after[k]);
      if (changed.length === 0) return;
      await trx.updateTable('employee').set({ ...after, updated_at: now }).where('id', '=', id).execute();
      const diff = Object.fromEntries(changed.map((k) => [k, [before[k], after[k]] as [Json, Json]]));
      await this.log(trx, actor, id, 'update', `изменено: ${changed.map((k) => LABELS[k]).join(', ')}`, diff);
    });
  }

  dismissEmployee(actor: Actor, id: string, reason: string): Promise<void> {
    return this.change(actor, async (trx) => {
      const e = await this.workingEmployee(trx, actor, id);
      if (id === actor.employeeId) throw new ApiException('SELF', 'Нельзя уволить самого себя.');
      if (e.is_doctor) {
        await this.shifts.freeze(trx, actor.clinicId);
        const { visits, waiting } = await this.workload.open(trx, id);
        if (visits + waiting > 0) {
          const parts = [visits > 0 && `предстоящих визитов: ${visits}`, waiting > 0 && `в листе ожидания: ${waiting}`].filter(Boolean).join(', ');
          throw new ApiException(
            'HAS_OPEN_WORK',
            `За врачом числятся пациенты (${parts}). Сначала перенесите их. Закрыть вход можно сразу, на вкладке «Пользователи».`,
            HttpStatus.CONFLICT,
            { visits, waiting },
          );
        }
      }
      await this.shifts.end(trx, actor, id);
      await trx
        .updateTable('employee')
        .set({ fired_at: await clinicToday(trx, actor.clinicId), dismiss_reason: reason, updated_at: now })
        .where('id', '=', id)
        .execute();
      const account = await this.userOf(trx, id);
      if (account && !account.is_blocked) {
        await trx.updateTable('app_user').set({ is_blocked: true, block_reason: 'Увольнение', updated_at: now }).where('id', '=', account.id).execute();
        await this.auth.revokeSessions(trx, account.id);
      }
      await this.log(trx, actor, id, 'dismiss', `уволен: ${reason}${account ? '; вход заблокирован' : ''}`);
    });
  }

  /** Вход после возвращения остаётся закрытым: его разблокируют отдельно (СОТ-06). */
  rehireEmployee(actor: Actor, id: string): Promise<void> {
    return this.change(actor, async (trx) => {
      const e = await this.employee(trx, actor, id);
      if (!e.fired_at) throw invalid('Сотрудник и так в штате.');
      await trx.updateTable('employee').set({ fired_at: null, dismiss_reason: null, updated_at: now }).where('id', '=', id).execute();
      await this.log(trx, actor, id, 'rehire', 'возвращён в штат');
    });
  }

  // ----------------------------------------------------------- пользователи

  createUser(actor: Actor, input: CreateUserDto): Promise<IssuedPasswordDto> {
    return this.change(actor, async (trx) => {
      const e = await this.workingEmployee(trx, actor, input.employeeId);
      if (await this.userOf(trx, e.id)) throw new ApiException('DUPLICATE', 'У сотрудника уже есть вход.');
      const issued = await this.insertUser(trx, e.id, e.position, input);
      await this.log(trx, actor, e.id, 'create', issued.summary);
      return issued.password;
    });
  }

  updateUser(actor: Actor, id: string, input: AccessInputDto): Promise<void> {
    return this.change(actor, async (trx) => {
      const user = await this.user(trx, actor, id);
      const e = await this.workingEmployee(trx, actor, user.employee_id);
      const next = await this.accessValues(trx, input, e.position, id);
      if (id === actor.userId && !next.roles.some((r) => r.code === 'manager')) {
        throw new ApiException('SELF', 'Нельзя снять роль управляющего с самого себя: раздел закроется, и вернуть её будет некому.');
      }
      const before = await this.rolesOf(trx, id);
      const rolesChanged = this.names(before) !== this.names(next.roles);
      const changes = [
        next.login !== user.login && `логин ${user.login} → ${next.login}`,
        rolesChanged && `роли: ${this.names(before)} → ${this.names(next.roles)}`,
      ].filter(Boolean);
      if (changes.length === 0) return;

      await trx.updateTable('app_user').set({ login: next.login, updated_at: now }).where('id', '=', id).execute();
      if (rolesChanged) {
        await trx.deleteFrom('user_role').where('user_id', '=', id).execute();
        await trx.insertInto('user_role').values(next.roles.map((r) => ({ user_id: id, role_id: r.id }))).execute();
        await this.auth.revokeSessions(trx, id, actor.sessionId);
      }
      await this.log(trx, actor, e.id, 'update', changes.join('; '));
    });
  }

  resetPassword(actor: Actor, id: string): Promise<IssuedPasswordDto> {
    return this.change(actor, async (trx) => {
      const user = await this.user(trx, actor, id);
      if (id === actor.userId) throw new ApiException('SELF', 'Свой пароль меняйте в меню, со вводом текущего.');
      if (user.is_blocked) throw invalid('Вход заблокирован. Сначала разблокируйте его.');
      const password = temporaryPassword();
      await trx
        .updateTable('app_user')
        .set({ password_hash: await hashPassword(password), must_change_password: true, failed_logins: 0, locked_until: null, updated_at: now })
        .where('id', '=', id)
        .execute();
      await this.auth.revokeSessions(trx, id);
      await this.log(trx, actor, user.employee_id, 'reset_password', 'пароль сброшен, выдан временный');
      return { login: user.login, password };
    });
  }

  blockUser(actor: Actor, id: string, reason: string): Promise<void> {
    return this.change(actor, async (trx) => {
      const user = await this.user(trx, actor, id);
      if (user.is_blocked) throw invalid('Вход уже заблокирован.');
      if (id === actor.userId) throw new ApiException('SELF', 'Нельзя заблокировать самого себя.');
      await trx.updateTable('app_user').set({ is_blocked: true, block_reason: reason, updated_at: now }).where('id', '=', id).execute();
      await this.auth.revokeSessions(trx, id);
      await this.log(trx, actor, user.employee_id, 'block', `вход заблокирован: ${reason}`);
    });
  }

  unblockUser(actor: Actor, id: string): Promise<void> {
    return this.change(actor, async (trx) => {
      const user = await this.user(trx, actor, id);
      if (!user.is_blocked) throw invalid('Вход не заблокирован.');
      await this.workingEmployee(trx, actor, user.employee_id);
      await trx
        .updateTable('app_user')
        .set({ is_blocked: false, block_reason: null, failed_logins: 0, locked_until: null, updated_at: now })
        .where('id', '=', id)
        .execute();
      await this.log(trx, actor, user.employee_id, 'unblock', 'вход разблокирован');
    });
  }

  // ------------------------------------------------------------- внутреннее

  /**
   * Изменения сотрудников идут по одному на клинику: проверки «логин свободен» и «управляющий остался»
   * не должны проскочить при двух одновременных запросах.
   */
  private change<T>(actor: Actor, fn: (trx: Trx) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext('staff'), hashtext(${actor.clinicId}))`.execute(trx);
      const result = await fn(trx);
      // СОТ-07: две управляющие, одновременно закрывшие вход друг другу, оставили бы клинику без доступа.
      const manager = await trx
        .selectFrom('app_user as u')
        .innerJoin('employee as e', 'e.id', 'u.employee_id')
        .innerJoin('user_role as ur', 'ur.user_id', 'u.id')
        .innerJoin('role_permission as p', 'p.role_id', 'ur.role_id')
        .select('u.id')
        .where('p.permission', '=', 'staff.manage')
        .where('u.is_blocked', '=', false)
        .where('e.clinic_id', '=', actor.clinicId)
        .executeTakeFirst();
      if (!manager) throw new ApiException('LAST_MANAGER', 'В клинике не останется управляющего с доступом.');
      return result;
    });
  }

  private log(trx: Trx, actor: Actor, employeeId: string, action: string, summary: string, diff?: Record<string, [Json, Json]>) {
    return this.audit.write(trx, actor, { action, entity: 'employee', entityId: employeeId, summary, diff });
  }

  private async employee(trx: Trx, actor: Actor, id: string): Promise<EmployeeRow> {
    const e = await trx.selectFrom('employee').selectAll().where('id', '=', id).where('clinic_id', '=', actor.clinicId).executeTakeFirst();
    if (!e) throw notFound('Сотрудник не найден.');
    return e as EmployeeRow;
  }

  private async workingEmployee(trx: Trx, actor: Actor, id: string): Promise<EmployeeRow> {
    const e = await this.employee(trx, actor, id);
    if (e.fired_at) throw new ApiException('DISMISSED', 'Сотрудник уволен. Сначала верните его в штат.');
    return e;
  }

  private async user(trx: Trx, actor: Actor, id: string): Promise<UserRow> {
    const u = await trx
      .selectFrom('app_user as u')
      .innerJoin('employee as e', 'e.id', 'u.employee_id')
      .selectAll('u')
      .where('u.id', '=', id)
      .where('e.clinic_id', '=', actor.clinicId)
      .executeTakeFirst();
    if (!u) throw notFound('Пользователь не найден.');
    return u;
  }

  private userOf(trx: Trx, employeeId: string): Promise<UserRow | undefined> {
    return trx.selectFrom('app_user').selectAll().where('employee_id', '=', employeeId).executeTakeFirst();
  }

  private rolesOf(trx: Trx, userId: string) {
    return trx
      .selectFrom('user_role as ur')
      .innerJoin('role as r', 'r.id', 'ur.role_id')
      .select(['r.id', 'r.code', 'r.name'])
      .where('ur.user_id', '=', userId)
      .orderBy('r.name')
      .execute();
  }

  private names(roles: { name: string }[]): string {
    return roles.map((r) => r.name).join(', ');
  }

  private async employeeValues(trx: Trx, actor: Actor, input: EmployeeInputDto, selfId?: string) {
    const phone = normalizePhone(input.phone);
    if (!phone) throw invalid('Телефон: 10 цифр после +7, например +7 900 000-12-34');
    if (input.position === 'other' && !input.jobTitle) throw invalid('Напишите название должности.');

    const isDoctor = input.position === 'doctor';
    let specialty_id: string | null = null;
    if (isDoctor) {
      const specialty = input.specialty && (await trx.selectFrom('specialty').select('id').where('name', '=', input.specialty).executeTakeFirst());
      if (!specialty) throw invalid('Выберите специализацию врача.');
      specialty_id = specialty.id;
      const year = new Date().getFullYear();
      const since = input.practiceSince;
      if (since != null && (since < year - 70 || since > year)) throw invalid('Проверьте год начала практики.');
    }

    const twin = await trx
      .selectFrom('employee')
      .select(['id', 'fired_at'])
      .where('clinic_id', '=', actor.clinicId)
      .where('phone', '=', phone)
      .where(sql`lower(concat_ws(' ', last_name, first_name, middle_name))`, '=', [input.lastName, input.firstName, input.middleName].filter(Boolean).join(' ').toLowerCase())
      .$if(Boolean(selfId), (q) => q.where('id', '<>', selfId!))
      .executeTakeFirst();
    if (twin) throw new ApiException('DUPLICATE', twin.fired_at ? 'Этот человек уже есть среди уволенных: верните его в штат.' : 'Такой сотрудник уже есть.');

    return {
      last_name: input.lastName,
      first_name: input.firstName,
      middle_name: input.middleName ?? null,
      position: input.position,
      is_doctor: isDoctor,
      job_title: input.position === 'other' ? input.jobTitle! : null,
      phone,
      email: input.email ?? null,
      specialty_id,
      practice_since: isDoctor ? (input.practiceSince ?? null) : null,
      bio: isDoctor ? (input.bio ?? null) : null,
    };
  }

  private async accessValues(trx: Trx, input: AccessInputDto, position: string, selfId?: string) {
    const login = input.login.toLowerCase();
    // Логин уволенного тоже занят: иначе его действия в журнале смешаются с действиями нового человека.
    const taken = await trx
      .selectFrom('app_user')
      .select('id')
      .where(sql`lower(login)`, '=', login)
      .$if(Boolean(selfId), (q) => q.where('id', '<>', selfId!))
      .executeTakeFirst();
    if (taken) throw new ApiException('LOGIN_TAKEN', `Логин ${login} уже занят.`);
    if (input.roles.includes('doctor') && position !== 'doctor') throw invalid('Роль «Врач» можно дать только сотруднику с должностью «Врач».');
    const roles = await trx.selectFrom('role').select(['id', 'code', 'name']).where('code', 'in', input.roles).orderBy('name').execute();
    return { login, roles };
  }

  private async insertUser(trx: Trx, employeeId: string, position: string, input: AccessInputDto): Promise<{ password: IssuedPasswordDto; summary: string }> {
    const { login, roles } = await this.accessValues(trx, input, position);
    const password = temporaryPassword();
    const { id } = await trx
      .insertInto('app_user')
      .values({ employee_id: employeeId, login, password_hash: await hashPassword(password), must_change_password: true })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx.insertInto('user_role').values(roles.map((r) => ({ user_id: id, role_id: r.id }))).execute();
    return { password: { login, password }, summary: `создан вход ${login}, роли: ${this.names(roles)}` };
  }
}
