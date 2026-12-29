import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { TakingsModule } from '../billing/takings.reader';
import { BooksModule } from '../books/books.service';
import { SupplyReadModule } from '../materials/supply-reader';
import { FinanceController } from './finance.controller';
import { FinanceService } from './finance.service';
import { SettlementsModule } from './settlements';

@Module({
  imports: [AuthModule, BooksModule, TakingsModule, SupplyReadModule, SettlementsModule],
  controllers: [FinanceController],
  providers: [FinanceService],
})
export class FinanceModule {}
