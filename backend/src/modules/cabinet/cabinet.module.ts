import { Module } from '@nestjs/common';
import { PatientsModule } from '../patients/patients.module';
import { PricelistModule } from '../pricelist/pricelist.module';
import { ScheduleModule } from '../schedule/schedule.module';
import { VisitsModule } from '../schedule/visits.reader';
import { StaffModule } from '../staff/staff.module';
import { CabinetController, MyCabinetController } from './cabinet.controller';
import { CabinetAuthService } from './cabinet-auth.service';
import { CabinetService } from './cabinet.service';
import { PrepService } from './prep.service';

@Module({
  imports: [PatientsModule, PricelistModule, ScheduleModule, StaffModule, VisitsModule],
  controllers: [CabinetController, MyCabinetController],
  providers: [CabinetAuthService, CabinetService, PrepService],
})
export class CabinetModule {}
