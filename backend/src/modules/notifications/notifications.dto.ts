import { ApiProperty, ApiPropertyOptional, OmitType, PickType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { Trim } from '../../common/text';
import { RULE_CODES, type RuleCode } from './reminder-rules';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export class ReminderRuleDto {
  @ApiProperty({ enum: RULE_CODES }) @IsIn(RULE_CODES) code!: RuleCode;
  @ApiProperty() name!: string;
  @ApiProperty() hint!: string;
  @ApiProperty() unit!: string;

  @ApiProperty({ type: 'integer', minimum: 1 })
  @IsInt({ message: 'Срок напоминания — целое число.' })
  @Min(1, { message: 'Срок напоминания — не меньше 1.' })
  value!: number;

  @ApiProperty() @IsBoolean() enabled!: boolean;

  @ApiProperty({ description: 'Подстановки: {имя}, {дата}, {время}, {врач}, {адрес}' })
  @Trim()
  @IsString()
  @MinLength(1, { message: 'Текст шаблона не может быть пустым.' })
  @MaxLength(500, { message: 'Текст шаблона: не больше 500 знаков.' })
  template!: string;
}
export class ReminderRuleInputDto extends PickType(ReminderRuleDto, ['code', 'value', 'enabled', 'template']) {}

export class ReminderSettingsDto {
  @ApiProperty({ type: [ReminderRuleDto] }) rules!: ReminderRuleDto[];
  @ApiProperty({ example: '22:00' }) @Matches(TIME, { message: 'Проверьте начало тихих часов.' }) quietFrom!: string;
  @ApiProperty({ example: '09:00' }) @Matches(TIME, { message: 'Проверьте конец тихих часов.' }) quietTo!: string;
  @ApiProperty({ type: String, nullable: true, description: 'null — шлюз не подключён, напоминания не уходят' }) smsProvider!: string | null;
}
export class ReminderSettingsInputDto extends OmitType(ReminderSettingsDto, ['rules', 'smsProvider']) {
  @ApiProperty({ type: [ReminderRuleInputDto] })
  @IsArray()
  @ArrayMinSize(RULE_CODES.length)
  @ArrayMaxSize(RULE_CODES.length)
  @ArrayUnique((r: ReminderRuleInputDto) => r.code)
  @ValidateNested({ each: true })
  @Type(() => ReminderRuleInputDto)
  rules!: ReminderRuleInputDto[];
}

export const LOG_STATUSES = ['queued', 'sent', 'delivered', 'confirmed', 'cancel_request', 'failed', 'opted_out'] as const;
export class NotificationLogEntryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'date-time' }) at!: string;
  @ApiProperty() patientName!: string;
  @ApiProperty() kind!: string;
  @ApiProperty({ enum: ['telegram', 'sms'], nullable: true, type: String }) channel!: 'telegram' | 'sms' | null;
  @ApiProperty({ enum: LOG_STATUSES, description: 'sent — шлюз принял, отчёта о доставке ещё нет' }) status!: (typeof LOG_STATUSES)[number];
  @ApiPropertyOptional({ description: 'Почему не ушло' }) error?: string;
}

export const RECALL_OUTCOMES = ['no_answer', 'call_later', 'declined'] as const;
export type RecallOutcome = (typeof RECALL_OUTCOMES)[number];
export class RecallAttemptDto {
  @ApiProperty({ format: 'date-time' }) at!: string;
  @ApiProperty() by!: string;
  @ApiProperty({ enum: RECALL_OUTCOMES }) outcome!: RecallOutcome;
  @ApiPropertyOptional() note?: string;
}
export class RecallTaskDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) patientId!: string;
  @ApiProperty() patientName!: string;
  @ApiProperty() patientPhone!: string;
  @ApiProperty() reason!: string;
  @ApiProperty({ format: 'date', description: 'Срок врача или день, когда пациент просил перезвонить' }) dueDate!: string;
  @ApiPropertyOptional({ description: 'Маркер «Только сообщения, не звонить»' }) noCalls?: boolean;
  @ApiProperty({ type: [RecallAttemptDto] }) attempts!: RecallAttemptDto[];
}
export class RecallAttemptInputDto {
  @ApiProperty({ enum: RECALL_OUTCOMES }) @IsIn(RECALL_OUTCOMES, { message: 'Выберите итог звонка.' }) outcome!: RecallOutcome;

  @ApiPropertyOptional({ format: 'date', description: 'Обязательна для call_later' })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, { message: 'Проверьте дату звонка.' })
  nextDate?: string;

  @ApiPropertyOptional({ description: 'Обязателен для declined' })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(300, { message: 'Комментарий: не больше 300 знаков.' })
  note?: string;
}
