import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DirectoriesService } from './directories.service';
import { DirectoriesController, ServiceCategoriesController, ServicesController } from './pricelist.controller';
import { PricelistService } from './pricelist.service';

@Module({
  imports: [AuthModule],
  controllers: [ServicesController, ServiceCategoriesController, DirectoriesController],
  providers: [PricelistService, DirectoriesService],
  exports: [PricelistService, DirectoriesService],
})
export class PricelistModule {}
