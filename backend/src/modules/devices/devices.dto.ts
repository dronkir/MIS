import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsString, Length, Matches } from 'class-validator';
import { Trim } from '../../common/text';

export const DEVICE_KINDS = ['board', 'kiosk'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];
/** Киоск заведут, когда у него появится свой сервер: пока подключать нечего. */
const AVAILABLE: DeviceKind[] = ['board'];

export class NewDeviceDto {
  @ApiProperty({ enum: DEVICE_KINDS, enumName: 'DeviceKind' })
  @IsIn(AVAILABLE, { message: 'Такие устройства пока не подключаются.' })
  kind!: DeviceKind;

  @ApiProperty({ maxLength: 60 })
  @Trim()
  @IsString({ message: 'Укажите название.' })
  @Length(1, 60, { message: 'Название: от 1 до 60 знаков.' })
  name!: string;
}

export class ConnectDto {
  @ApiProperty({ pattern: '^\\d{6}$' })
  @Matches(/^\d{6}$/, { message: 'Введите шесть цифр кода.' })
  code!: string;
}

export class ConnectCodeDto {
  @ApiProperty() id!: string;
  @ApiProperty({ description: 'Шесть цифр. Показывается один раз' }) code!: string;
  @ApiProperty({ description: 'Сколько минут действует' }) validMin!: number;
}

export class DeviceDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: DEVICE_KINDS, enumName: 'DeviceKind' }) kind!: DeviceKind;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'Код уже вводили на устройстве' }) connected!: boolean;
  @ApiProperty({ description: 'Выходило на связь в последние минуты' }) online!: boolean;
  @ApiPropertyOptional({ format: 'date-time' }) connectedAt?: string;
  @ApiPropertyOptional({ format: 'date-time' }) lastSeenAt?: string;
}

export class ThisDeviceDto {
  @ApiProperty({ enum: DEVICE_KINDS, enumName: 'DeviceKind' }) kind!: DeviceKind;
  @ApiProperty() name!: string;
}
