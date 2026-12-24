import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PatientsModule } from '../patients/patients.module';
import { PricelistModule } from '../pricelist/pricelist.module';
import { ScheduleModule } from '../schedule/schedule.module';
import { ChartsService } from './charts.service';
import { EncountersService } from './encounters.service';
import { TreatmentReadModule } from './plan-reader';
import { PlansService } from './plans.service';
import { DentalChartsController, DiarySnippetsController, EncountersController, PatientTreatmentController, PlansController, StartVisitController } from './treatment.controller';

@Module({
  imports: [AuthModule, PatientsModule, PricelistModule, ScheduleModule, TreatmentReadModule],
  controllers: [PlansController, PatientTreatmentController, DentalChartsController, StartVisitController, EncountersController, DiarySnippetsController],
  providers: [PlansService, ChartsService, EncountersService],
})
export class TreatmentModule {}
