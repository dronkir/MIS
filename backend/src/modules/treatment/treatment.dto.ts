import { ApiProperty, ApiPropertyOptional, type ApiPropertyOptions } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsInt, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { Trim } from '../../common/text';
import { IDS_KINDS, type IdsKind } from '../pricelist/pricelist.dto';
import { AppointmentViewDto } from '../schedule/schedule.dto';

export const PLAN_STATUSES = ['draft', 'agreed', 'in_progress', 'completed', 'cancelled'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];
export const TOOTH_STATUSES = ['H', 'C', 'P', 'Pt', 'Pd', 'Cr', 'Vk', 'I', 'R', 'O', 'U'] as const;
export type ToothStatus = (typeof TOOTH_STATUSES)[number];
export const SNIPPET_FIELDS = ['complaints', 'objective', 'treatment', 'recommendations'] as const;

const STAGE_MAX = { message: 'Название этапа: не больше 100 знаков.' };
const TEXT_MAX = { message: 'Поле дневника: не больше 10 000 знаков.' };

// ---------------------------------------------------------------- план

export class AddedOnVisitDto {
  @ApiProperty() appointmentId!: string;
  @ApiProperty({ format: 'date-time' }) at!: string;
}

export class PlanItemDto {
  @ApiProperty() id!: string;
  @ApiProperty() stage!: string;
  @ApiProperty({ description: 'Номера FDI через запятую; пусто — без зуба' }) tooth!: string;
  @ApiProperty() serviceId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: [String], description: 'Состав на момент добавления (ПРС-04)' }) includes!: string[];
  @ApiProperty({ enum: IDS_KINDS, enumName: 'IdsKind', description: 'Какой ИДС нужен: снимок, услуга могла уйти в архив' }) idsKind!: IdsKind;
  @ApiProperty() consultation!: boolean;
  @ApiProperty() priceKop!: number;
  @ApiProperty({ enum: ['planned', 'done'] }) state!: 'planned' | 'done';
  @ApiPropertyOptional({ format: 'date-time' }) doneAt?: string;
  @ApiProperty() paidKop!: number;
  @ApiPropertyOptional({ description: 'Скидка и возврат после подписания сметы: цена позиции в плане не меняется' }) discountKop?: number;
  @ApiPropertyOptional({ type: AddedOnVisitDto }) addedOnVisit?: AddedOnVisitDto;
  @ApiPropertyOptional({ format: 'date-time', description: 'Добавлена в подписанный план и ждёт подписи пациента' }) pendingSince?: string;
}

export class SignedEstimateBriefDto {
  @ApiProperty() revision!: number;
  @ApiProperty({ format: 'date-time' }) signedAt!: string;
  @ApiProperty() totalKop!: number;
}

export class TreatmentPlanDto {
  @ApiProperty() id!: string;
  @ApiProperty() number!: number;
  @ApiProperty() title!: string;
  @ApiProperty() patientId!: string;
  @ApiProperty() doctorId!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiPropertyOptional({ format: 'date-time', description: 'Первая подпись сметы' }) agreedAt?: string;
  @ApiProperty({ enum: PLAN_STATUSES, enumName: 'PlanStatus' }) status!: PlanStatus;
  @ApiProperty({ type: [String] }) stages!: string[];
  @ApiProperty({ type: [PlanItemDto] }) items!: PlanItemDto[];
  @ApiProperty({ description: 'Передаётся при подписи: подписать можно только то, что было на экране' }) version!: number;
  @ApiProperty({ type: [SignedEstimateBriefDto], description: 'Подписанные версии сметы по порядку' }) signed!: SignedEstimateBriefDto[];
}

export class SignedItemDto {
  @ApiProperty() id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty() tooth!: string;
  @ApiProperty({ type: [String] }) includes!: string[];
  @ApiProperty() priceKop!: number;
}
export class SignedStageDto {
  @ApiProperty() title!: string;
  @ApiProperty({ type: [SignedItemDto] }) items!: SignedItemDto[];
}
/** Смета ровно в том виде, в каком её подписали. */
export class SignedEstimateDto extends SignedEstimateBriefDto {
  @ApiProperty() planNumber!: number;
  @ApiProperty() title!: string;
  @ApiProperty() patientId!: string;
  @ApiProperty() patientName!: string;
  @ApiProperty() doctorName!: string;
  @ApiProperty({ description: 'Кто отметил подпись пациента' }) recordedBy!: string;
  @ApiProperty({ type: [SignedStageDto] }) stages!: SignedStageDto[];
}

export class PlanBriefDto {
  @ApiProperty() id!: string;
  @ApiProperty() number!: number;
  @ApiProperty() title!: string;
  @ApiProperty() doctorId!: string;
  @ApiProperty({ enum: PLAN_STATUSES, enumName: 'PlanStatus' }) status!: PlanStatus;
  @ApiProperty() doneCount!: number;
  @ApiProperty() itemCount!: number;
  @ApiProperty() totalKop!: number;
  @ApiProperty() paidKop!: number;
}

export class AddPlanItemDto {
  @ApiProperty()
  @IsUUID(undefined, { message: 'Выберите услугу.' })
  serviceId!: string;

  @ApiPropertyOptional({ description: 'Нет такого этапа — создаётся. Не указан — первый' })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(100, STAGE_MAX)
  stage?: string;

  @ApiPropertyOptional({ description: '«36», «36, 37», «14–16»' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  tooth?: string;

  @ApiPropertyOptional({ description: 'Быстрое изменение плана в идущем приёме (ПЛН-06)' })
  @IsOptional()
  @IsUUID()
  appointmentId?: string;
}

export class AddPlanStageDto {
  @ApiProperty()
  @Trim()
  @IsString({ message: 'Назовите этап.' })
  @MinLength(1, { message: 'Назовите этап.' })
  @MaxLength(100, STAGE_MAX)
  title!: string;
}

export class TransferPlanDto {
  @ApiProperty()
  @IsUUID(undefined, { message: 'Выберите врача.' })
  doctorId!: string;

  @ApiProperty({ description: 'Попадает в журнал действий' })
  @Trim()
  @IsString({ message: 'Укажите причину передачи.' })
  @MinLength(3, { message: 'Укажите причину передачи.' })
  @MaxLength(200, { message: 'Причина: не больше 200 знаков.' })
  reason!: string;
}

export class AgreePlanDto {
  @ApiProperty({ description: 'Версия плана, которую распечатали и подписали' })
  @IsInt({ message: 'Обновите экран.' })
  version!: number;
}

// --------------------------------------------------------------- приём

export class NewTreatmentDto {
  @ApiProperty()
  @Trim()
  @IsString({ message: 'Назовите лечение: например, «Лечение 36» или «Острая боль».' })
  @MinLength(3, { message: 'Назовите лечение: например, «Лечение 36» или «Острая боль».' })
  @MaxLength(200, { message: 'Название лечения: не больше 200 знаков.' })
  title!: string;

  @ApiPropertyOptional({ description: 'Острая боль: план пустой, врач сразу идёт в приём' })
  @IsOptional()
  @IsBoolean()
  urgent?: boolean;
}

export class StartVisitDto {
  @ApiPropertyOptional({ description: 'В рамках лечения: незавершённый план этого пациента' })
  @IsOptional()
  @IsUUID()
  planId?: string;

  @ApiPropertyOptional({ type: NewTreatmentDto, description: 'Новое лечение: создаётся черновик плана' })
  @IsOptional()
  @ValidateNested()
  @Type(() => NewTreatmentDto)
  newPlan?: NewTreatmentDto;

  @ApiPropertyOptional({ description: 'Экстренный приём без согласия (ч. 9 ст. 20 323-ФЗ)' })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MinLength(10, { message: 'Опишите причину: не меньше 10 символов.' })
  @MaxLength(1000, { message: 'Причина: не больше 1000 знаков.' })
  emergencyReason?: string;
}

export class StartVisitResultDto {
  @ApiProperty() planId!: string;
  @ApiProperty({ enum: ['plan', 'visit'], description: 'Куда вести врача: на формирование плана или сразу в приём' }) next!: 'plan' | 'visit';
}

export class DiagnosisInputDto {
  @ApiProperty()
  @IsString({ message: 'Выберите диагноз из списка.' })
  @MaxLength(10, { message: 'Выберите диагноз из списка.' })
  code!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^[1-4][1-8]$/, { message: 'Зуб в диагнозе: номер от 11 до 48.' })
  tooth?: string;
}

export class EncounterInputDto {
  @ApiProperty() @IsString() @MaxLength(10_000, TEXT_MAX) complaints!: string;
  @ApiProperty() @IsString() @MaxLength(10_000, TEXT_MAX) anamnesis!: string;
  @ApiProperty() @IsString() @MaxLength(10_000, TEXT_MAX) objective!: string;
  @ApiProperty() @IsString() @MaxLength(10_000, TEXT_MAX) treatment!: string;
  @ApiProperty() @IsString() @MaxLength(10_000, TEXT_MAX) recommendations!: string;

  @ApiProperty({ type: [DiagnosisInputDto], description: 'Название сервер берёт из справочника' })
  @IsArray()
  @ArrayMaxSize(20, { message: 'Диагнозов не больше 20.' })
  @ArrayUnique((d: DiagnosisInputDto) => `${d?.code} ${d?.tooth ?? ''}`, { message: 'Один и тот же диагноз указан дважды.' })
  @ValidateNested({ each: true })
  @Type(() => DiagnosisInputDto)
  diagnoses!: DiagnosisInputDto[];

  @ApiProperty({ type: Number, nullable: true })
  @IsOptional()
  @IsInt({ message: 'Повторный визит: число недель.' })
  @Min(1, { message: 'Повторный визит: от 1 до 104 недель.' })
  @Max(104, { message: 'Повторный визит: от 1 до 104 недель.' })
  recallWeeks!: number | null;
}

export class CloseServiceDto {
  @ApiProperty()
  @IsUUID()
  serviceId!: string;

  @ApiPropertyOptional({ description: 'Позиция плана. Пусто — только консультация при отказе от лечения (ПЛН-07)' })
  @IsOptional()
  @IsUUID()
  planItemId?: string;
}

export class CloseEncounterDto extends EncounterInputDto {
  @ApiProperty({ type: [CloseServiceDto], description: 'Цену, зуб и состав сервер берёт из плана' })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CloseServiceDto)
  services!: CloseServiceDto[];
}

export class DraftSavedDto {
  @ApiProperty({ format: 'date-time' }) savedAt!: string;
}

export class EncounterDiagnosisDto {
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiPropertyOptional() tooth?: string;
}

export class EncounterDto {
  @ApiProperty() appointmentId!: string;
  @ApiProperty() complaints!: string;
  @ApiProperty() anamnesis!: string;
  @ApiProperty() objective!: string;
  @ApiProperty() treatment!: string;
  @ApiProperty() recommendations!: string;
  @ApiProperty({ type: [EncounterDiagnosisDto] }) diagnoses!: EncounterDiagnosisDto[];
  @ApiProperty({ type: Number, nullable: true }) recallWeeks!: number | null;
  @ApiPropertyOptional({ format: 'date-time' }) draftSavedAt?: string;
  @ApiProperty({ description: '0 — приём ещё не закрыт' }) versions!: number;
}

export class RenderedServiceDto {
  @ApiProperty() id!: string;
  @ApiProperty() appointmentId!: string;
  @ApiProperty() patientId!: string;
  @ApiProperty() serviceId!: string;
  @ApiProperty() planItemId!: string;
  @ApiProperty() name!: string;
  @ApiPropertyOptional() tooth?: string;
  @ApiProperty() qty!: number;
  @ApiProperty() priceKop!: number;
  @ApiPropertyOptional({ description: 'Скидка и возврат' }) discountKop?: number;
  @ApiProperty({ enum: ['plan'] }) source!: 'plan';
  @ApiProperty() sourceNote!: string;
  @ApiProperty({ type: [String] }) includes!: string[];
  @ApiProperty({ format: 'date-time' }) renderedAt!: string;
  @ApiProperty() paidKop!: number;
}

const TEETH_SCHEMA: ApiPropertyOptions = { type: 'object', additionalProperties: { type: 'string', enum: [...TOOTH_STATUSES] }, description: 'Номер FDI → состояние зуба' };

export class DentalChartDto {
  @ApiProperty() id!: string;
  @ApiProperty() patientId!: string;
  @ApiPropertyOptional() appointmentId?: string;
  @ApiPropertyOptional() planId?: string;
  @ApiProperty({ format: 'date-time' }) takenAt!: string;
  @ApiProperty(TEETH_SCHEMA) teeth!: Record<string, ToothStatus>;
}

export class SaveChartDto {
  @ApiProperty() @IsUUID() patientId!: string;
  @ApiProperty() @IsUUID() planId!: string;

  @ApiPropertyOptional({ description: 'Идущий приём по этому плану: снимок попадёт в его запись' })
  @IsOptional()
  @IsUUID()
  appointmentId?: string;

  @ApiProperty(TEETH_SCHEMA)
  @IsObject({ message: 'Проверьте зубную формулу.' })
  teeth!: Record<string, ToothStatus>;
}

export class EncounterViewDto {
  @ApiProperty({ type: AppointmentViewDto }) appointment!: AppointmentViewDto;
  @ApiProperty({ type: EncounterDto }) encounter!: EncounterDto;
  @ApiProperty({ type: [RenderedServiceDto] }) services!: RenderedServiceDto[];
  @ApiProperty({ type: [DentalChartDto], description: 'Все снимки формулы пациента, свежие сверху' }) charts!: DentalChartDto[];
  @ApiProperty({ type: [String] }) medicalAlerts!: string[];
  @ApiPropertyOptional({ type: TreatmentPlanDto }) plan?: TreatmentPlanDto;
}

export class DiarySnippetDto {
  @ApiProperty() title!: string;
  @ApiProperty({ enum: SNIPPET_FIELDS }) field!: (typeof SNIPPET_FIELDS)[number];
  @ApiProperty() text!: string;
}
