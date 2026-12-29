import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../auth/access';
import { type Actor, CurrentActor } from '../auth/actor';
import { NotificationLogEntryDto, RecallAttemptInputDto, RecallTaskDto, ReminderSettingsDto, ReminderSettingsInputDto } from './notifications.dto';
import { RecallsService } from './recalls.service';
import { ReminderSettingsService } from './settings.service';

@ApiTags('recalls')
@Controller('recalls')
export class RecallsController {
  constructor(private readonly recalls: RecallsService) {}

  @Get()
  @RequirePermission('appointment.manage')
  @ApiOkResponse({ type: [RecallTaskDto], description: 'Кому звонить сегодня: срок наступил, а пациент не записан' })
  list(@CurrentActor() actor: Actor): Promise<RecallTaskDto[]> {
    return this.recalls.list(actor);
  }

  @Post(':id/attempts')
  @RequirePermission('appointment.manage')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Итог звонка. call_later убирает из списка до nextDate, declined — насовсем' })
  attempt(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: RecallAttemptInputDto): Promise<void> {
    return this.recalls.attempt(actor, id, dto);
  }
}

@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly settings: ReminderSettingsService) {}

  @Get()
  @RequirePermission('settings.notifications')
  @ApiOkResponse({ type: [NotificationLogEntryDto], description: 'Журнал отправки: последние 200, свежие сверху' })
  log(@CurrentActor() actor: Actor): Promise<NotificationLogEntryDto[]> {
    return this.settings.log(actor);
  }

  @Get('settings')
  @RequirePermission('settings.notifications')
  @ApiOkResponse({ type: ReminderSettingsDto })
  view(@CurrentActor() actor: Actor): Promise<ReminderSettingsDto> {
    return this.settings.view(actor);
  }

  @Put('settings')
  @RequirePermission('settings.notifications')
  @HttpCode(204)
  @ApiNoContentResponse()
  save(@CurrentActor() actor: Actor, @Body() dto: ReminderSettingsInputDto): Promise<void> {
    return this.settings.save(actor, dto);
  }
}
