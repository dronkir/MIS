import { Module } from '@nestjs/common';
import { DbModule } from './db/database';
import { AuditModule } from './modules/audit/audit.service';
import { AuthModule } from './modules/auth/auth.module';
import { BillingModule } from './modules/billing/billing.module';
import { BoardModule } from './modules/board/board.module';
import { FinanceModule } from './modules/finance/finance.module';
import { CabinetModule } from './modules/cabinet/cabinet.module';
import { HealthController } from './modules/health/health.controller';
import { MaterialsModule } from './modules/materials/materials.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { PatientsModule } from './modules/patients/patients.module';
import { PricelistModule } from './modules/pricelist/pricelist.module';
import { RosterModule } from './modules/roster/roster.module';
import { ScheduleModule } from './modules/schedule/schedule.module';
import { StaffModule } from './modules/staff/staff.module';
import { TreatmentModule } from './modules/treatment/treatment.module';

/**
 * Модульный монолит: один процесс, модули по доменам (см. docs/architecture.md, раздел 3).
 * Каждый блок добавляет сюда одну строку. Порядок блоков — backend/README.md.
 */
@Module({
  imports: [
    DbModule,
    AuditModule,
    AuthModule,
    StaffModule,
    PatientsModule,
    PricelistModule,
    RosterModule,
    ScheduleModule,
    TreatmentModule,
    BillingModule,
    FinanceModule,
    MaterialsModule,
    NotificationsModule,
    CabinetModule,
    BoardModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
