import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { StaffModule } from '../staff/staff.module';
import { RoomsController, RosterController } from './roster.controller';
import { RosterService } from './roster.service';
import { ShiftsModule } from './shifts.service';
import { RosterVisits } from './visits';

@Module({
  imports: [AuthModule, StaffModule, ShiftsModule],
  controllers: [RosterController, RoomsController],
  providers: [RosterService, RosterVisits],
})
export class RosterModule {}
