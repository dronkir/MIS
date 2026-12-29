import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { Public } from '../auth/access';
import {
  BookDto,
  CabinetDayDto,
  CabinetInfoDto,
  CabinetPersonDto,
  CabinetSessionDto,
  CabinetVisitDto,
  CodeSentDto,
  IdentifiedDto,
  IdentifyDto,
  MoveDto,
  NewPersonDto,
  PersonProfileDto,
  PrepDto,
  RemindersDto,
  SendCodeDto,
  SessionTokenDto,
  SlotsQueryDto,
  SubmitDataDto,
  SubmitHealthDto,
  VerifyCodeDto,
  VersionDto,
} from './cabinet.dto';
import { CabinetAuthService, CabinetGuard, CurrentPatient, type PatientSession } from './cabinet-auth.service';
import { CabinetService } from './cabinet.service';
import { PrepService } from './prep.service';

/** Публичный фасад (architecture.md, 4.3). Только эти адреса видны из интернета. */
export const PUBLIC_PREFIX = 'api/public/v1';
const Id = () => Param('id', new ParseUUIDPipe());

/** До входа. */
@ApiTags('cabinet')
@Public()
@Controller(PUBLIC_PREFIX)
export class CabinetController {
  constructor(
    private readonly auth: CabinetAuthService,
    private readonly cabinet: CabinetService,
  ) {}

  @Get('info')
  @ApiOkResponse({ type: CabinetInfoDto, description: 'Врачи и услуги, на которые можно записаться с сайта' })
  info(): Promise<CabinetInfoDto> {
    return this.cabinet.info();
  }

  @Post('auth/otp')
  @HttpCode(200)
  @ApiOkResponse({ type: CodeSentDto, description: 'Ответ одинаковый для знакомого и незнакомого номера' })
  sendCode(@Body() dto: SendCodeDto, @Req() req: FastifyRequest): Promise<CodeSentDto> {
    return this.auth.sendCode(dto.phone, dto.consent, req.ip);
  }

  @Post('auth/otp/verify')
  @HttpCode(200)
  @ApiOkResponse({ type: SessionTokenDto })
  async verify(@Body() dto: VerifyCodeDto, @Req() req: FastifyRequest): Promise<SessionTokenDto> {
    return { token: await this.auth.verify(dto.phone, dto.code, req.ip, dto.client) };
  }
}

/** После входа. Сеанс проверяет CabinetGuard, права сотрудников здесь ни при чём. */
@ApiTags('cabinet')
@ApiBearerAuth()
@ApiUnauthorizedResponse()
@Public()
@UseGuards(CabinetGuard)
@Controller(PUBLIC_PREFIX)
export class MyCabinetController {
  constructor(
    private readonly auth: CabinetAuthService,
    private readonly cabinet: CabinetService,
    private readonly prep: PrepService,
  ) {}

  @Delete('me')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Удалить доступ: закрыть все сеансы номера. Карточка остаётся в клинике' })
  deleteAccess(@CurrentPatient() s: PatientSession): Promise<void> {
    return this.auth.deleteAccess(s);
  }

  @Get('me/people/:id/prep')
  @ApiOkResponse({ type: PrepDto, description: 'Что пациенту осталось сделать до ближайшего визита' })
  visitPrep(@CurrentPatient() s: PatientSession, @Id() id: string): Promise<PrepDto> {
    return this.prep.prep(s, id);
  }

  @Get('me/people/:id/profile')
  @ApiOkResponse({ type: PersonProfileDto, description: '«Мои данные»: что записано в карточке и что ждёт сверки' })
  profile(@CurrentPatient() s: PatientSession, @Id() id: string): Promise<PersonProfileDto> {
    return this.prep.profile(s, id);
  }

  @Post('me/people/:id/profile-changes')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Новые данные пациента. В карточку попадут после сверки врачом или ассистентом' })
  changeData(@CurrentPatient() s: PatientSession, @Id() id: string, @Body() dto: SubmitDataDto): Promise<void> {
    return this.prep.changeData(s, id, dto);
  }

  @Post('me/people/:id/health-form')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Анкета здоровья. Ответы на приёме подтверждает врач' })
  submitHealth(@CurrentPatient() s: PatientSession, @Id() id: string, @Body() dto: SubmitHealthDto): Promise<void> {
    return this.prep.submitHealth(s, id, dto);
  }

  @Get('me/people/:id/reminders')
  @ApiOkResponse({ type: RemindersDto })
  reminders(@CurrentPatient() s: PatientSession, @Id() id: string): Promise<RemindersDto> {
    return this.prep.reminders(s, id);
  }

  @Put('me/people/:id/reminders')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Выключить: отозвать согласие на напоминания' })
  setReminders(@CurrentPatient() s: PatientSession, @Id() id: string, @Body() dto: RemindersDto): Promise<void> {
    return this.prep.setReminders(s, id, dto.on);
  }

  @Post('auth/logout')
  @HttpCode(204)
  @ApiNoContentResponse()
  signOut(@CurrentPatient() s: PatientSession): Promise<void> {
    return this.auth.signOut(s);
  }

  @Get('me')
  @ApiOkResponse({ type: CabinetSessionDto })
  me(@CurrentPatient() s: PatientSession): Promise<CabinetSessionDto> {
    return this.cabinet.session(s);
  }

  @Post('me/identify')
  @HttpCode(200)
  @ApiOkResponse({ type: IdentifiedDto, description: 'found = false: карточки с этим телефоном и датой рождения нет' })
  identify(@CurrentPatient() s: PatientSession, @Body() dto: IdentifyDto): Promise<IdentifiedDto> {
    return this.cabinet.identify(s, dto.birthDate);
  }

  @Post('me/people')
  @ApiCreatedResponse({ type: CabinetPersonDto })
  addPerson(@CurrentPatient() s: PatientSession, @Body() dto: NewPersonDto): Promise<CabinetPersonDto> {
    return this.cabinet.addPerson(s, dto);
  }

  @Get('me/people/:id/appointments')
  @ApiOkResponse({ type: [CabinetVisitDto] })
  visits(@CurrentPatient() s: PatientSession, @Id() id: string): Promise<CabinetVisitDto[]> {
    return this.cabinet.visitsOf(s, id);
  }

  @Post('me/people/:id/appointments')
  @ApiCreatedResponse({ type: CabinetVisitDto, description: 'Время занято — 409 APPOINTMENT_OVERLAP' })
  book(@CurrentPatient() s: PatientSession, @Id() id: string, @Body() dto: BookDto): Promise<CabinetVisitDto> {
    return this.cabinet.book(s, id, dto);
  }

  @Get('slots')
  @ApiOkResponse({ type: [CabinetDayDto], description: 'Только дни, где есть свободное время' })
  slots(@CurrentPatient() s: PatientSession, @Query() q: SlotsQueryDto): Promise<CabinetDayDto[]> {
    return this.cabinet.slots(s, q);
  }

  @Patch('me/appointments/:id')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Перенос не позже чем за 4 часа, к тому же врачу' })
  move(@CurrentPatient() s: PatientSession, @Id() id: string, @Body() dto: MoveDto): Promise<void> {
    return this.cabinet.move(s, id, dto);
  }

  @Post('me/appointments/:id/confirm')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Подтвердить визит или отозвать просьбу об отмене' })
  confirm(@CurrentPatient() s: PatientSession, @Id() id: string, @Body() dto: VersionDto): Promise<void> {
    return this.cabinet.confirm(s, id, dto.version);
  }

  @Post('me/appointments/:id/cancel-request')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Время держится, пока решение не примет администратор' })
  requestCancel(@CurrentPatient() s: PatientSession, @Id() id: string, @Body() dto: VersionDto): Promise<void> {
    return this.cabinet.requestCancel(s, id, dto.version);
  }
}
