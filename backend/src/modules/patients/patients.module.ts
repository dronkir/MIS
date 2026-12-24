import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { HealthService } from './health.service';
import { PatientReader } from './patient-reader';
import { MarkersController, PatientsController } from './patients.controller';
import { PatientsService } from './patients.service';
import { SubmissionsService } from './submissions.service';

@Module({
  imports: [AuthModule],
  controllers: [PatientsController, MarkersController],
  providers: [PatientReader, PatientsService, HealthService, SubmissionsService],
  exports: [PatientReader, PatientsService, HealthService, SubmissionsService],
})
export class PatientsModule {}
