import { Injectable, type PipeTransform } from '@nestjs/common';
import { ApiExtraModels, ApiProperty, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayNotEmpty, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, MaxLength, ValidateIf, ValidateNested } from 'class-validator';
import { invalid } from '../../common/errors';
import { Trim } from '../../common/text';
import { type Position, POSITIONS } from '../staff/staff.dto';
import { CELL_KINDS, CORRECTION_REASONS } from './roster.cells';

@Injectable()
export class MonthPipe implements PipeTransform<unknown, string> {
  transform(value: unknown): string {
    if (typeof value !== 'string' || !/^20\d\d-(0[1-9]|1[0-2])$/.test(value)) throw invalid('Проверьте месяц.');
    return value;
  }
}

const TIME = { message: 'Проверьте время: начало раньше конца, шаг 15 минут.' };
const INTERVALS = { message: 'В дне может быть один или два интервала работы.' };

export class WorkShiftDto {
  @ApiProperty({ description: 'Минуты от полуночи по времени клиники, шаг 15' })
  @IsInt(TIME)
  from!: number;

  @ApiProperty()
  @IsInt(TIME)
  to!: number;

  @ApiPropertyOptional({ description: 'Обязателен у врача, у ассистента желателен, у остальных не хранится' })
  @IsOptional()
  @IsUUID(undefined, { message: 'Кабинет не найден.' })
  roomId?: string;
}

export class RosterCellInputDto {
  @ApiProperty({ enum: CELL_KINDS, enumName: 'RosterCellKind' })
  @IsIn(CELL_KINDS, { message: 'Выберите вид отсутствия.' })
  kind!: (typeof CELL_KINDS)[number];

  @ApiPropertyOptional({ type: [WorkShiftDto], description: 'Только при kind = work: один или два интервала, обед — разрыв между ними' })
  @ValidateIf((o: RosterCellInputDto) => o.kind === 'work')
  @IsArray(INTERVALS)
  @ArrayMinSize(1, INTERVALS)
  @ArrayMaxSize(2, INTERVALS)
  @ValidateNested({ each: true })
  @Type(() => WorkShiftDto)
  shifts?: WorkShiftDto[];
}

export class RosterChangeDto {
  @ApiProperty()
  @IsUUID(undefined, { message: 'Сотрудник не найден.' })
  employeeId!: string;

  @ApiProperty({ type: [String], description: 'Дни этого месяца, YYYY-MM-DD' })
  @IsArray({ message: 'Выберите хотя бы один день.' })
  @ArrayNotEmpty({ message: 'Выберите хотя бы один день.' })
  @IsString({ each: true, message: 'День не относится к этому месяцу.' })
  dates!: string[];

  /** null передаётся явно: пропущенное поле не должно стирать смены. */
  @ApiProperty({ type: RosterCellInputDto, nullable: true, description: 'null — выходной' })
  @ValidateIf((o: RosterChangeDto) => o.cell !== null)
  @IsObject({ message: 'Укажите смену, отсутствие или выходной.' })
  @ValidateNested()
  @Type(() => RosterCellInputDto)
  cell!: RosterCellInputDto | null;

  @ApiPropertyOptional({ description: `Обязательна после утверждения. Одна из: ${CORRECTION_REASONS.join(', ')}` })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  reason?: string;

  @ApiPropertyOptional({ description: 'Обязателен для причины «Другое»', maxLength: 500 })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'Комментарий: не больше 500 знаков.' })
  comment?: string;

  @ApiPropertyOptional({ description: 'Управляющая видела, что записанные пациенты останутся без врача' })
  @IsOptional()
  @IsBoolean()
  confirmVisits?: boolean;
}

export class ApproveRosterDto {
  @ApiProperty({ description: 'Версия, которую управляющая видела на экране' })
  @IsInt({ message: 'Обновите страницу и повторите.' })
  version!: number;
}

export class RosterChangedDto {
  @ApiProperty({ description: 'Сколько дней изменилось' }) changed!: number;
}

export class RosterCellDto {
  @ApiProperty({ enum: CELL_KINDS, enumName: 'RosterCellKind' }) kind!: (typeof CELL_KINDS)[number];
  @ApiPropertyOptional({ type: [WorkShiftDto] }) shifts?: WorkShiftDto[];
  @ApiPropertyOptional({ enum: POSITIONS, enumName: 'Position', description: 'Должность на день смены, только при kind = work' }) position?: Position;
}

const Days = (description: string) => ApiProperty({ type: 'object', additionalProperties: { $ref: getSchemaPath(RosterCellDto) }, description });

export class RosterPeriodDto {
  @ApiProperty({ description: 'YYYY-MM' }) month!: string;
  @ApiProperty({ enum: ['draft', 'approved'] }) status!: 'draft' | 'approved';
  @ApiPropertyOptional({ format: 'date-time' }) approvedAt?: string;
  @ApiPropertyOptional() approvedBy?: string;
  @ApiProperty() version!: number;
}

@ApiExtraModels(RosterCellDto)
export class RosterRowDto {
  @ApiProperty() employeeId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: POSITIONS, enumName: 'Position' }) position!: Position;
  @ApiProperty() positionText!: string;
  @ApiPropertyOptional({ description: 'YYYY-MM-DD' }) dismissedAt?: string;
  @Days('Утверждённый план по датам. В черновике пуст') plan!: Record<string, RosterCellDto>;
  @Days('Черновик графика, после утверждения — табель. Нет даты — выходной') days!: Record<string, RosterCellDto>;
}

export class RosterCorrectionDto {
  @ApiProperty() id!: string;
  @ApiProperty() employeeId!: string;
  @ApiProperty({ description: 'YYYY-MM-DD' }) date!: string;
  @ApiProperty({ type: RosterCellDto, nullable: true }) before!: RosterCellDto | null;
  @ApiProperty({ type: RosterCellDto, nullable: true }) after!: RosterCellDto | null;
  @ApiProperty() reason!: string;
  @ApiPropertyOptional() comment?: string;
  @ApiProperty({ format: 'date-time' }) at!: string;
  @ApiProperty() who!: string;
}

export class StrandedVisitDto {
  @ApiProperty() id!: string;
  @ApiProperty({ format: 'date-time' }) start!: string;
  @ApiProperty() patientName!: string;
  @ApiProperty() doctorName!: string;
}

export class RosterViewDto {
  @ApiProperty({ type: RosterPeriodDto }) period!: RosterPeriodDto;
  @ApiProperty({ type: [RosterRowDto] }) rows!: RosterRowDto[];
  @ApiProperty({ type: [RosterCorrectionDto], description: 'Свежие сверху. Без права roster.manage пусто: в причинах бывают личные сведения' }) corrections!: RosterCorrectionDto[];
  @ApiProperty({ type: [StrandedVisitDto], description: 'Предстоящие визиты месяца, у которых врача нет в смене' }) strandedVisits!: StrandedVisitDto[];
}

export class RoomDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
}
