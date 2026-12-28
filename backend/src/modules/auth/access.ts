import { applyDecorators, type CanActivate, type ExecutionContext, HttpStatus, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiCookieAuth, ApiForbiddenResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { ApiException } from '../../common/errors';
import type { DeviceKind } from '../devices/devices.dto';
import { DevicesService } from '../devices/devices.service';
import { type AuthedRequest, can } from './actor';
import { AuthService } from './auth.service';
import { readDeviceCookie, readSessionCookie } from './cookie';
import type { Permission } from './permissions';

type Rule = { kind: 'public' } | { kind: 'signed-in'; allowTemporaryPassword: boolean } | { kind: 'permission'; permission: Permission } | { kind: 'device'; devices: readonly DeviceKind[]; permission?: Permission };
const ACCESS = 'minimis:access';

const secured = (rule: Rule) => applyDecorators(SetMetadata(ACCESS, rule), ApiCookieAuth(), ApiUnauthorizedResponse(), ApiForbiddenResponse());

/** Без входа: проверка здоровья и сам вход. */
export const Public = () => SetMetadata(ACCESS, { kind: 'public' } satisfies Rule);
/** Любой вошедший сотрудник. */
export const SignedIn = (opts: { allowTemporaryPassword?: boolean } = {}) =>
  secured({ kind: 'signed-in', allowTemporaryPassword: opts.allowTemporaryPassword ?? false });
/** Только с правом. Роль по имени в коде не проверяем (принцип 5 архитектуры). */
export const RequirePermission = (permission: Permission) => secured({ kind: 'permission', permission });
/** Экрану в холле нужного вида, а с permission — ещё и сотруднику с этим правом. Остальные эндпоинты устройству закрыты. */
export const AllowDevice = (devices: readonly DeviceKind[], permission?: Permission) => secured({ kind: 'device', devices, permission });

/**
 * Общий для всех эндпоинтов. Эндпоинт, у которого доступ не объявлен, закрыт:
 * забытый декоратор не откроет данные пациентов.
 */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    private readonly devices: DevicesService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<Rule | undefined>(ACCESS, [ctx.getHandler(), ctx.getClass()]);
    if (rule?.kind === 'public') return true;

    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    if (rule?.kind === 'device') {
      const deviceToken = readDeviceCookie(req.headers.cookie);
      const device = deviceToken ? await this.devices.authenticate(deviceToken, req.ip) : null;
      if (device && rule.devices.includes(device.kind)) {
        req.device = device;
        return true;
      }
      if (!rule.permission) throw new ApiException('DEVICE_NOT_CONNECTED', 'Устройство не подключено. Введите код.', HttpStatus.UNAUTHORIZED);
    }
    const token = readSessionCookie(req.headers.cookie);
    // Экраны сами обновляются каждые 15–30 секунд. Если продлевать сессию на каждом запросе,
    // автовыход (НФ-06) не сработает никогда, поэтому чтение продлевает её только с признаком активности человека.
    const active = req.method !== 'GET' || req.headers['x-user-active'] === '1';
    const actor = token ? await this.auth.authenticate(token, req.ip, active) : null;
    if (!actor) throw new ApiException('UNAUTHENTICATED', 'Войдите в систему.', HttpStatus.UNAUTHORIZED);
    req.actor = actor;

    if (actor.mustChangePassword && !(rule?.kind === 'signed-in' && rule.allowTemporaryPassword)) {
      throw new ApiException('PASSWORD_CHANGE_REQUIRED', 'Сначала задайте свой пароль.', HttpStatus.FORBIDDEN);
    }
    if (rule?.kind === 'signed-in') return true;
    if ((rule?.kind === 'permission' || rule?.kind === 'device') && rule.permission && can(actor, rule.permission)) return true;
    throw new ApiException('PERMISSION_DENIED', 'Недостаточно прав для этого действия.', HttpStatus.FORBIDDEN);
  }
}
