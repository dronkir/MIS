import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ShiftsModule } from '../roster/shifts.service';
import { DoctorWorkload } from './doctor-workload';
import { DoctorsController, EmployeesController, UsersController } from './staff.controller';
import { StaffService } from './staff.service';

@Module({
  imports: [AuthModule, ShiftsModule],
  controllers: [EmployeesController, UsersController, DoctorsController],
  providers: [StaffService, DoctorWorkload],
  exports: [StaffService],
})
export class StaffModule {}
