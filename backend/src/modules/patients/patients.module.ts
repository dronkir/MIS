import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { HealthService } from './health.service';
import { PatientReader } from './patient-reader';
import { MarkersController, PatientsController } from './patients.controller';
import { PatientsService } from './patients.service';
import { SubmissionsService } from './submissions.service';
import { TimelineSources } from './timeline-sources';

@Module({
  imports: [AuthModule],
  controllers: [PatientsController, MarkersController],
  providers: [PatientReader, PatientsService, HealthService, SubmissionsService, TimelineSources],
  exports: [PatientReader, PatientsService, HealthService, SubmissionsService, TimelineSources],
})
export class PatientsModule {}
