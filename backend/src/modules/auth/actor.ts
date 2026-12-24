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

export type AuthedRequest = FastifyRequest & { actor?: Actor };

export const can = (actor: Actor, permission: Permission) => actor.permissions.includes(permission);

export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext): Actor => {
  const { actor } = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!actor) throw new Error('CurrentActor на эндпоинте без входа');
  return actor;
});
