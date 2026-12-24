import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public, SignedIn } from './access';
import { type Actor, CurrentActor } from './actor';
import { AuthService } from './auth.service';
import { clearSessionCookie, setSessionCookie } from './cookie';
import { PERMISSIONS, type Permission, type RoleCode, ROLES } from './permissions';

class LoginDto {
  @ApiProperty()
  @IsString({ message: 'Укажите логин.' })
  @MinLength(1, { message: 'Укажите логин.' })
  @MaxLength(64, { message: 'Неверный логин или пароль.' })
  login!: string;

  @ApiProperty()
  @IsString({ message: 'Укажите пароль.' })
  @MinLength(1, { message: 'Укажите пароль.' })
  @MaxLength(200, { message: 'Неверный логин или пароль.' })
  password!: string;
}

class ChangePasswordDto {
  @ApiProperty()
  @IsString({ message: 'Укажите текущий пароль.' })
  @MaxLength(200, { message: 'Текущий пароль неверный.' })
  currentPassword!: string;

  @ApiProperty({ minLength: 10 })
  @IsString({ message: 'Укажите новый пароль.' })
  @MaxLength(200, { message: 'Пароль: не больше 200 знаков.' })
  newPassword!: string;
}

class MeDto {
  @ApiProperty() userId!: string;
  @ApiProperty() employeeId!: string;
  @ApiProperty() login!: string;
  @ApiProperty({ description: 'Фамилия и инициалы' }) name!: string;
  @ApiProperty({ type: String, nullable: true, description: 'Заполнено у врача' }) doctorId!: string | null;
  @ApiProperty({ enum: ROLES, isArray: true, enumName: 'RoleCode' }) roles!: RoleCode[];
  @ApiProperty({ enum: PERMISSIONS, isArray: true, enumName: 'Permission' }) permissions!: Permission[];
  @ApiProperty({ description: 'Выдан временный пароль: до смены доступны только /auth/*' }) mustChangePassword!: boolean;
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login')
  @Public()
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Сессия в cookie mm_session. Дальше GET /auth/me' })
  async login(@Body() dto: LoginDto, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply): Promise<void> {
    setSessionCookie(reply, await this.auth.login(dto.login, dto.password, { ip: req.ip, userAgent: req.headers['user-agent'] }));
  }

  @Post('logout')
  @SignedIn({ allowTemporaryPassword: true })
  @HttpCode(204)
  @ApiNoContentResponse()
  async logout(@CurrentActor() actor: Actor, @Res({ passthrough: true }) reply: FastifyReply): Promise<void> {
    await this.auth.logout(actor);
    clearSessionCookie(reply);
  }

  @Get('me')
  @SignedIn({ allowTemporaryPassword: true })
  @ApiOkResponse({ type: MeDto })
  me(@CurrentActor() a: Actor): MeDto {
    return {
      userId: a.userId,
      employeeId: a.employeeId,
      login: a.login,
      name: a.name,
      doctorId: a.doctorId,
      roles: a.roles,
      permissions: a.permissions,
      mustChangePassword: a.mustChangePassword,
    };
  }

  @Post('password')
  @SignedIn({ allowTemporaryPassword: true })
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Пароль сменён, остальные сеансы пользователя закрыты' })
  changePassword(@CurrentActor() actor: Actor, @Body() dto: ChangePasswordDto): Promise<void> {
    return this.auth.changePassword(actor, dto.currentPassword, dto.newPassword);
  }
}
