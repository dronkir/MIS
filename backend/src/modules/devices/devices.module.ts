import { Module } from '@nestjs/common';
import { DevicesController, ThisDeviceController } from './devices.controller';
import { DevicesService } from './devices.service';

@Module({
  controllers: [DevicesController, ThisDeviceController],
  providers: [DevicesService],
  exports: [DevicesService],
})
export class DevicesModule {}
