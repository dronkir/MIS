import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AllowDevice, Public, RequirePermission } from '../auth/access';
import { type Actor, CurrentActor, CurrentDevice, type Device } from '../auth/actor';
import { readDeviceCookie, setDeviceCookie } from '../auth/cookie';
import { ConnectCodeDto, ConnectDto, DEVICE_KINDS, DeviceDto, NewDeviceDto, ThisDeviceDto } from './devices.dto';
import { DevicesService } from './devices.service';

const Id = () => Param('id', new ParseUUIDPipe());

@ApiTags('devices')
@Controller('devices')
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Get()
  @RequirePermission('staff.manage')
  @ApiOkResponse({ type: [DeviceDto] })
  list(@CurrentActor() actor: Actor): Promise<DeviceDto[]> {
    return this.devices.list(actor);
  }

  @Post()
  @RequirePermission('staff.manage')
  @ApiCreatedResponse({ type: ConnectCodeDto, description: 'Код вводят на устройстве по адресу /device' })
  create(@CurrentActor() actor: Actor, @Body() dto: NewDeviceDto): Promise<ConnectCodeDto> {
    return this.devices.create(actor, dto);
  }

  @Post(':id/code')
  @RequirePermission('staff.manage')
  @ApiCreatedResponse({ type: ConnectCodeDto, description: 'Новый код. Прежнее подключение закроется, когда код введут' })
  newCode(@CurrentActor() actor: Actor, @Id() id: string): Promise<ConnectCodeDto> {
    return this.devices.newCode(actor, id);
  }

  @Delete(':id')
  @RequirePermission('staff.manage')
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Устройство отключено сразу' })
  revoke(@CurrentActor() actor: Actor, @Id() id: string): Promise<void> {
    return this.devices.revoke(actor, id);
  }
}

/** Сторона самого устройства. */
@ApiTags('devices')
@Controller('device')
export class ThisDeviceController {
  constructor(private readonly devices: DevicesService) {}

  @Get()
  @AllowDevice(DEVICE_KINDS)
  @ApiOkResponse({ type: ThisDeviceDto })
  current(@CurrentDevice() device: Device, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply): ThisDeviceDto {
    // Браузер хранит cookie не дольше 400 дней: продлеваем, пока устройство работает.
    setDeviceCookie(reply, readDeviceCookie(req.headers.cookie)!);
    return { kind: device.kind, name: device.name };
  }

  @Post('connect')
  @Public()
  @HttpCode(204)
  @ApiNoContentResponse({ description: 'Токен устройства в cookie mm_device. Дальше GET /device' })
  async connect(@Body() dto: ConnectDto, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply): Promise<void> {
    setDeviceCookie(reply, await this.devices.connect(dto.code, req.ip));
  }
}
