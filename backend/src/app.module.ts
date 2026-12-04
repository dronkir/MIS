import { Module } from '@nestjs/common';
import { HealthController } from './modules/health/health.controller';

/**
 * Модульный монолит: один процесс, модули по доменам (см. docs/architecture.md, раздел 3).
 * Модули этапа 1 подключаются сюда по мере реализации:
 * auth, users, schedule, patients, medical, dental-chart, plans, pricing,
 * billing, fiscal, documents, reports, notifications, audit.
 */
@Module({
  controllers: [HealthController],
})
export class AppModule {}
