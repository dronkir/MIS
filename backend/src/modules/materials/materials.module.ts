import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BooksModule } from '../books/books.service';
import { SettlementsModule } from '../finance/settlements';
import { CatalogService } from './catalog.service';
import { InventoryService } from './inventory.service';
import { MaterialsController } from './materials.controller';
import { MaterialsReader } from './materials.reader';
import { OrdersService } from './orders.service';
import { StockUsageModule } from './stock-usage.reader';
import { ReceiptsService } from './receipts.service';
import { StockService } from './stock.service';
import { SuppliesService } from './supplies.service';

@Module({
  imports: [AuthModule, BooksModule, SettlementsModule, StockUsageModule],
  controllers: [MaterialsController],
  providers: [CatalogService, OrdersService, SuppliesService, StockService, InventoryService, ReceiptsService, MaterialsReader],
})
export class MaterialsModule {}
