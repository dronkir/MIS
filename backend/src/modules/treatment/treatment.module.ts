import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LedgerModule } from '../billing/ledger.service';
import { PatientsModule } from '../patients/patients.module';
import { PricelistModule } from '../pricelist/pricelist.module';
import { ScheduleModule } from '../schedule/schedule.module';
import { StaffModule } from '../staff/staff.module';
import { ChartsService } from './charts.service';
import { EncountersService } from './encounters.service';
import { TreatmentReadModule } from './plan-reader';
import { PlansService } from './plans.service';
import { DentalChartsController, DiarySnippetsController, EncountersController, PatientTreatmentController, PlansController, StartVisitController } from './treatment.controller';

@Module({
  imports: [AuthModule, LedgerModule, PatientsModule, PricelistModule, ScheduleModule, StaffModule, TreatmentReadModule],
  controllers: [PlansController, PatientTreatmentController, DentalChartsController, StartVisitController, EncountersController, DiarySnippetsController],
  providers: [PlansService, ChartsService, EncountersService],
})
export class TreatmentModule {}
