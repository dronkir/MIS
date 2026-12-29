import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { FiscalModule } from '../fiscal/fiscal.service';
import { GatewayStatusModule } from '../notifications/gateway-status';
import { PatientsModule } from '../patients/patients.module';
import { ScheduleModule } from '../schedule/schedule.module';
import { CashShiftsController, DiscountsController, FiscalController, PaymentsController } from './billing.controller';
import { CashShiftsService } from './cash-shifts.service';
import { DiscountsService } from './discounts.service';
import { PaymentsService } from './payments.service';
import { RegistersService } from './registers.service';

@Module({
  imports: [AuthModule, PatientsModule, ScheduleModule, FiscalModule, GatewayStatusModule],
  controllers: [PaymentsController, CashShiftsController, FiscalController, DiscountsController],
  providers: [PaymentsService, CashShiftsService, RegistersService, DiscountsService],
})
export class BillingModule {}
