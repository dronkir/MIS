import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PatientsModule } from '../patients/patients.module';
import { ScheduleModule } from '../schedule/schedule.module';
import { GatewayStatusModule } from './gateway-status';
import { NotificationsController, RecallsController } from './notifications.controller';
import { ReminderQueue } from './queue.service';
import { RecallsService } from './recalls.service';
import { RepliesService } from './replies.service';
import { ReminderSettingsService } from './settings.service';

@Module({
  imports: [AuthModule, PatientsModule, ScheduleModule, GatewayStatusModule],
  controllers: [RecallsController, NotificationsController],
  providers: [ReminderSettingsService, RecallsService, RepliesService, ReminderQueue],
  exports: [RepliesService],
})
export class NotificationsModule {}
