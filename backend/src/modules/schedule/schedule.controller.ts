import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission, SignedIn } from '../auth/access';
import { type Actor, CurrentActor } from '../auth/actor';
import { AppointmentsService } from './appointments.service';
import {
  AppointmentViewDto,
  BookingInfoDto,
  CancelRequestDto,
  DayGridDto,
  DayLoadDto,
  DayQueryDto,
  FreeDayDto,
  FreeDaysQueryDto,
  LoadQueryDto,
  NewAppointmentDto,
  MoveWaitlistEntryDto,
  NewWaitlistEntryDto,
  PeriodQueryDto,
  RemoveWaitlistEntryDto,
  RescheduleDto,
  ScriptAckDto,
  SetStatusDto,
  VersionDto,
  WaitlistItemDto,
  WaitlistQueryDto,
} from './schedule.dto';
import { ScheduleService } from './schedule.service';
import { WaitlistService } from './waitlist.service';

const Id = (name = 'id') => Param(name, new ParseUUIDPipe());

@ApiTags('schedule')
@Controller('schedule')
export class ScheduleController {
  constructor(private readonly schedule: ScheduleService) {}

  @Get('grid')
  @RequirePermission('schedule.view')
  @ApiOkResponse({ type: [DayGridDto], description: 'Визиты, смены и перерывы по дням' })
  grid(@CurrentActor() actor: Actor, @Query() q: PeriodQueryDto): Promise<DayGridDto[]> {
    return this.schedule.grid(actor, q);
  }

  @Get('load')
  @RequirePermission('schedule.view')
  @ApiOkResponse({ type: [DayLoadDto] })
  load(@CurrentActor() actor: Actor, @Query() q: LoadQueryDto): Promise<DayLoadDto[]> {
    return this.schedule.load(actor, q);
  }

  @Get('free')
  @RequirePermission('appointment.create')
  @ApiOkResponse({ type: [FreeDayDto], description: 'Дни со свободным временем под визит нужной длины (КЦ-02)' })
  free(@CurrentActor() actor: Actor, @Query() q: FreeDaysQueryDto): Promise<FreeDayDto[]> {
    return this.schedule.free(actor, q);
  }

  @Get('doctors/:doctorId')
  @RequirePermission('doctor.day')
  @ApiOkResponse({ type: [AppointmentViewDto], description: 'Визиты врача за день' })
  doctorDay(@CurrentActor() actor: Actor, @Id('doctorId') doctorId: string, @Query() q: DayQueryDto): Promise<AppointmentViewDto[]> {
    return this.schedule.doctorDay(actor, doctorId, q.date);
  }
}

@ApiTags('appointments')
@Controller('appointments')
export class AppointmentsController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Post()
  @RequirePermission('appointment.create')
  @ApiCreatedResponse({ type: AppointmentViewDto, description: 'Врач определяется сменой в кабинете. Время занято — 409 APPOINTMENT_OVERLAP' })
  create(@CurrentActor() actor: Actor, @Body() dto: NewAppointmentDto): Promise<AppointmentViewDto> {
    return this.appointments.create(actor, dto);
  }

  @Get('cancel-requests')
  @RequirePermission('appointment.manage')
  @ApiOkResponse({ type: [AppointmentViewDto], description: 'Пациенты просят отменить визит, сотрудник ещё не ответил. По времени визита' })
  cancelRequests(@CurrentActor() actor: Actor): Promise<AppointmentViewDto[]> {
    return this.appointments.cancelRequests(actor);
  }

  @Get(':id')
  @RequirePermission('schedule.view')
  @ApiOkResponse({ type: AppointmentViewDto })
  one(@CurrentActor() actor: Actor, @Id() id: string): Promise<AppointmentViewDto> {
    return this.appointments.one(actor, id);
  }

  @Patch(':id')
  @RequirePermission('appointment.manage')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Перенос. Новое время начала сбрасывает подтверждение' })
  reschedule(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: RescheduleDto): Promise<void> {
    return this.appointments.reschedule(actor, id, dto);
  }

  @Post(':id/status')
  @RequirePermission('schedule.view')
  @HttpCode(204)
  @ApiNoContentResponse({ description: '«Пришёл» и «Не пришёл» — appointment.arrive, остальное — appointment.manage. «Записан» после «Пришёл» и «Не пришёл» снимает ошибочную отметку: только в день визита и до начала приёма, право appointment.arrive. «В кресле» и «Завершён» ставит приём' })
  setStatus(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: SetStatusDto): Promise<void> {
    return this.appointments.setStatus(actor, id, dto);
  }

  @Post(':id/cancel-request')
  @RequirePermission('appointment.manage')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Ответ на просьбу пациента отменить визит' })
  resolveCancelRequest(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: CancelRequestDto): Promise<void> {
    return this.appointments.resolveCancelRequest(actor, id, dto.accept);
  }

  @Post(':id/invite')
  @RequirePermission('schedule.view')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Пригласить в кабинет через табло или повторить сигнал: appointment.arrive или лечащий врач визита. Прежнее приглашение в этот кабинет снимается' })
  invite(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: VersionDto): Promise<void> {
    return this.appointments.invite(actor, id, dto.version);
  }

  @Delete(':id/invite')
  @RequirePermission('schedule.view')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Снять приглашение с табло' })
  cancelInvite(@CurrentActor() actor: Actor, @Id() id: string, @Query() q: VersionDto): Promise<void> {
    return this.appointments.cancelInvite(actor, id, q.version);
  }

  @Post(':id/script-ack')
  @RequirePermission('appointment.create')
  @HttpCode(204)
  @ApiNoContentResponse()
  acknowledgeScript(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: ScriptAckDto): Promise<void> {
    return this.appointments.acknowledgeScript(actor, id, dto.version);
  }
}

@ApiTags('appointments')
@Controller('patients/:id/appointments')
export class PatientAppointmentsController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Get()
  @RequirePermission('patient.view')
  @ApiOkResponse({ type: [AppointmentViewDto], description: 'Все записи пациента, свежие сверху. Открытие пишется в журнал действий' })
  list(@CurrentActor() actor: Actor, @Id() id: string): Promise<AppointmentViewDto[]> {
    return this.appointments.ofPatient(actor, id);
  }
}

@ApiTags('waitlist')
@Controller('waitlist')
export class WaitlistController {
  constructor(private readonly waitlist: WaitlistService) {}

  @Get()
  @RequirePermission('appointment.create')
  @ApiOkResponse({ type: [WaitlistItemDto] })
  list(@CurrentActor() actor: Actor, @Query() q: WaitlistQueryDto): Promise<WaitlistItemDto[]> {
    return this.waitlist.list(actor, q);
  }

  @Post()
  @RequirePermission('appointment.create')
  @ApiCreatedResponse({ type: WaitlistItemDto })
  add(@CurrentActor() actor: Actor, @Body() dto: NewWaitlistEntryDto): Promise<WaitlistItemDto> {
    return this.waitlist.add(actor, dto);
  }

  @Post(':id/date')
  @RequirePermission('appointment.create')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Задача перенесена на другой день' })
  move(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: MoveWaitlistEntryDto): Promise<void> {
    return this.waitlist.move(actor, id, dto.date);
  }

  @Post(':id/remove')
  @RequirePermission('appointment.create')
  @HttpCode(204)
  @ApiNoContentResponse()
  remove(@CurrentActor() actor: Actor, @Id() id: string, @Body() dto: RemoveWaitlistEntryDto): Promise<void> {
    return this.waitlist.remove(actor, id, dto.reason, dto.comment);
  }
}

@ApiTags('directories')
@Controller('directories/booking')
export class BookingInfoController {
  constructor(private readonly schedule: ScheduleService) {}

  @Get()
  @SignedIn()
  @ApiOkResponse({ type: BookingInfoDto })
  info(@CurrentActor() actor: Actor): Promise<BookingInfoDto> {
    return this.schedule.bookingInfo(actor);
  }
}
