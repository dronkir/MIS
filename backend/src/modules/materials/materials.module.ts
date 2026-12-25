import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BooksModule } from '../books/books.service';
import { SettlementsModule } from '../finance/settlements';
import { CatalogService } from './catalog.service';
import { MaterialsController } from './materials.controller';
import { OrdersService } from './orders.service';
import { StockUsageModule } from './stock-usage.reader';
import { StockService } from './stock.service';
import { SuppliesService } from './supplies.service';

@Module({
  imports: [AuthModule, BooksModule, SettlementsModule, StockUsageModule],
  controllers: [MaterialsController],
  providers: [CatalogService, OrdersService, SuppliesService, StockService],
})
export class MaterialsModule {}
