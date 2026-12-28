import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Permission, RoleCode } from './permissions';

/** Кто выполняет запрос. Собирается из сессии на каждом запросе, поэтому смена прав действует сразу. */
export interface Actor {
  userId: string;
  sessionId: string;
  employeeId: string;
  clinicId: string;
  login: string;
  name: string;
  /** Заполнено у сотрудника с должностью «Врач». */
  doctorId: string | null;
  roles: RoleCode[];
  permissions: Permission[];
  mustChangePassword: boolean;
  ip: string;
}

/** Пациент в кабинете на сайте (ЛК). Не сотрудник: прав и учётной записи у него нет. */
export interface Visitor {
  clinicId: string;
  sessionId: string;
  ip: string;
  userId?: undefined;
}
/** Кто изменил данные: сотрудник или сам пациент. */
export type Author = Actor | Visitor;
export type ClinicScope = Pick<Actor, 'clinicId'>;
/** Подпись вместо имени сотрудника. */
export const BY_PATIENT = 'пациент через сайт';

export type AuthedRequest = FastifyRequest & { actor?: Actor };

export const can = (actor: Actor, permission: Permission) => actor.permissions.includes(permission);

export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext): Actor => {
  const { actor } = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!actor) throw new Error('CurrentActor на эндпоинте без входа');
  return actor;
});
