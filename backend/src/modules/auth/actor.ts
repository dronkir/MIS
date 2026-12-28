import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { DeviceKind } from '../devices/devices.dto';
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
/** Экран в холле. sessionId — id устройства: по нему его действия находятся в журнале. */
export interface Device extends Visitor {
  kind: DeviceKind;
  name: string;
}
/** Кто изменил данные: сотрудник или сам пациент. */
export type Author = Actor | Visitor;
export type ClinicScope = Pick<Actor, 'clinicId'>;
/** Подпись вместо имени сотрудника. */
export const BY_PATIENT = 'пациент через сайт';

export type AuthedRequest = FastifyRequest & { actor?: Actor; device?: Device };

export const can = (actor: Actor, permission: Permission) => actor.permissions.includes(permission);

export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext): Actor => {
  const { actor } = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!actor) throw new Error('CurrentActor на эндпоинте без входа');
  return actor;
});

export const CurrentDevice = createParamDecorator((_: unknown, ctx: ExecutionContext): Device => {
  const { device } = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!device) throw new Error('CurrentDevice на эндпоинте без @AllowDevice');
  return device;
});

/** Клиника сотрудника или устройства: для эндпоинтов, которые открыты обоим. */
export const CurrentScope = createParamDecorator((_: unknown, ctx: ExecutionContext): ClinicScope => {
  const { actor, device } = ctx.switchToHttp().getRequest<AuthedRequest>();
  const scope = device ?? actor;
  if (!scope) throw new Error('CurrentScope на эндпоинте без входа');
  return { clinicId: scope.clinicId };
});
