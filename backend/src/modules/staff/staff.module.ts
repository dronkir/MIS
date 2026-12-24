import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ShiftsModule } from '../roster/shifts.service';
import { VisitsModule } from '../schedule/visits.reader';
import { TreatmentReadModule } from '../treatment/plan-reader';
import { DoctorWorkload } from './doctor-workload';
import { DoctorsController, EmployeesController, UsersController } from './staff.controller';
import { StaffService } from './staff.service';

@Module({
  imports: [AuthModule, ShiftsModule, VisitsModule, TreatmentReadModule],
  controllers: [EmployeesController, UsersController, DoctorsController],
  providers: [StaffService, DoctorWorkload],
  exports: [StaffService],
})
export class StaffModule {}
