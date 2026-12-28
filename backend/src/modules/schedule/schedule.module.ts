import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PatientsModule } from '../patients/patients.module';
import { PricelistModule } from '../pricelist/pricelist.module';
import { ShiftsModule } from '../roster/shifts.service';
import { StaffModule } from '../staff/staff.module';
import { TreatmentReadModule } from '../treatment/plan-reader';
import { AppointmentReader } from './appointment.reader';
import { AppointmentsService } from './appointments.service';
import { AppointmentsController, BookingInfoController, PatientAppointmentsController, ScheduleController, WaitlistController } from './schedule.controller';
import { ScheduleService } from './schedule.service';
import { VisitsModule } from './visits.reader';
import { WaitlistService } from './waitlist.service';

@Module({
  imports: [AuthModule, StaffModule, PatientsModule, PricelistModule, ShiftsModule, VisitsModule, TreatmentReadModule],
  controllers: [ScheduleController, AppointmentsController, PatientAppointmentsController, WaitlistController, BookingInfoController],
  providers: [ScheduleService, AppointmentReader, AppointmentsService, WaitlistService],
  exports: [AppointmentsService, ScheduleService],
})
export class ScheduleModule {}
