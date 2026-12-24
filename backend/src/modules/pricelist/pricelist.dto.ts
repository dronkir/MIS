import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayNotEmpty, ArrayUnique, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { cleanText, Trim } from '../../common/text';

export const IDS_KINDS = ['therapy', 'endo', 'ortho', 'surgery', 'hygiene'] as const;
export type IdsKind = (typeof IDS_KINDS)[number];
export const DIRECTIONS = ['therapy', 'surgery', 'implant', 'ortho', 'hygiene'] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const SERVICE_STATES = ['draft', 'active', 'archived'] as const;
export type ServiceState = (typeof SERVICE_STATES)[number];

/** 10 млн ₽: защита от лишних нулей, а не бизнес-правило. */
const MAX_PRICE_KOP = 1_000_000_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Код номенклатуры (приказ 804н): буквы A и B латинские, но с русской раскладки их вводят кириллицей. */
const NmuCode = () =>
  Transform(({ value }) => {
    const v = cleanText(value);
    return typeof v === 'string' ? v.toUpperCase().replace('А', 'A').replace('В', 'B') || undefined : v;
  });
/** Состав: пустые строки, которые остаются от пустых абзацев, не нужны. */
const Lines = () => Transform(({ value }) => (Array.isArray(value) ? value.map(cleanText).filter((x) => x !== '') : value));

export class ServiceInputDto {
  @ApiPropertyOptional({ description: 'Внутренний код клиники. Можно указать позже, но без него услугу не включить' })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(30, { message: 'Код услуги: не больше 30 знаков.' })
  code?: string;

  @ApiProperty()
  @Trim()
  @IsString({ message: 'Укажите название услуги.' })
  @MinLength(1, { message: 'Укажите название услуги.' })
  @MaxLength(300, { message: 'Название услуги: не больше 300 знаков.' })
  name!: string;

  @ApiProperty()
  @IsUUID(undefined, { message: 'Выберите раздел.' })
  categoryId!: string;

  @ApiPropertyOptional({ description: 'Код по Номенклатуре медицинских услуг (приказ 804н)' })
  @NmuCode()
  @IsOptional()
  @Matches(/^[AB]\d{2}(\.\d{2,3}){2,4}$/, { message: 'Код НМУ: например A16.07.002 или B01.065.001.' })
  nmuCode?: string;

  @ApiPropertyOptional({ description: '0 — услуга внутри визита, сама время не занимает' })
  @IsOptional()
  @IsInt({ message: 'Длительность: целое число минут.' })
  @Min(0, { message: 'Длительность: от 0 до 480 минут.' })
  @Max(480, { message: 'Длительность: от 0 до 480 минут.' })
  durationMin?: number;

  @ApiPropertyOptional({ enum: IDS_KINDS, enumName: 'IdsKind', description: 'Вид вмешательства: какое ИДС нужно' })
  @IsOptional()
  @IsIn(IDS_KINDS, { message: 'Выберите вид вмешательства.' })
  idsKind?: IdsKind;

  @ApiPropertyOptional({ description: 'Название из справочника специализаций, если не следует из вида вмешательства' })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  specialty?: string;

  @ApiProperty({ description: 'Единственное, что можно оказать без подписанного плана (ПЛН-07)' })
  @IsBoolean({ message: 'Укажите, консультация ли это.' })
  consultation!: boolean;

  @ApiPropertyOptional({ description: 'Кратко для пациента' })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(300, { message: 'Кратко для пациента: не больше 300 знаков.' })
  summary?: string;

  @ApiPropertyOptional({ description: 'Подсказка врачу, в печать не идёт' })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'Подсказка врачу: не больше 500 знаков.' })
  doctorNote?: string;

  @ApiProperty({ type: [String], description: 'Состав «под ключ» по порядку, без цен (ПРС-04)' })
  @Lines()
  @IsArray({ message: 'Состав услуги: список строк.' })
  @ArrayMaxSize(50, { message: 'Состав услуги: не больше 50 строк.' })
  @IsString({ each: true, message: 'Состав услуги: список строк.' })
  @MaxLength(200, { each: true, message: 'Строка состава: не больше 200 знаков.' })
  includes!: string[];
}

export class UpdateServiceDto extends ServiceInputDto {
  @ApiProperty({ description: 'Версия, которую видел сотрудник' })
  @IsInt({ message: 'Обновите экран.' })
  version!: number;
}

export class PriceInputDto {
  @ApiProperty()
  @IsInt({ message: 'Укажите цену.' })
  @Min(0, { message: 'Цена не может быть отрицательной.' })
  @Max(MAX_PRICE_KOP, { message: 'Проверьте цену: больше 10 млн ₽.' })
  priceKop!: number;

  @ApiProperty({ description: 'Дата вступления в силу, не раньше сегодняшней' })
  @Matches(DAY, { message: 'Укажите дату, с которой действует цена.' })
  @IsDateString({ strict: true }, { message: 'Укажите дату, с которой действует цена.' })
  from!: string;
}

export class ServiceIdsDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayNotEmpty({ message: 'Выберите услуги.' })
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID(undefined, { each: true, message: 'Услуга не найдена.' })
  ids!: string[];
}

export class CategoryInputDto {
  @ApiProperty()
  @Trim()
  @IsString({ message: 'Укажите название раздела.' })
  @MinLength(1, { message: 'Укажите название раздела.' })
  @MaxLength(100, { message: 'Название раздела: не больше 100 знаков.' })
  name!: string;

  @ApiPropertyOptional({ enum: DIRECTIONS, enumName: 'Direction', description: 'Направление для отчётов (ОТЧ-01)' })
  @IsOptional()
  @IsIn(DIRECTIONS, { message: 'Выберите направление.' })
  direction?: Direction;
}

/** Строка файла. Пустая ячейка не передаётся и ничего не стирает. */
export class ImportRowDto extends PartialType(OmitType(ServiceInputDto, ['categoryId'])) {
  @ApiProperty({ description: 'Номер строки в файле, для сообщений' })
  @IsInt()
  row!: number;

  @ApiPropertyOptional({ description: 'Раздел. Нового раздела нет — будет создан' })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'Название раздела: не больше 100 знаков.' })
  category?: string;

  @ApiPropertyOptional({ enum: DIRECTIONS, enumName: 'Direction' })
  @IsOptional()
  @IsIn(DIRECTIONS, { message: 'Неизвестное направление.' })
  direction?: Direction;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt({ message: 'Проверьте цену.' })
  @Min(0, { message: 'Цена не может быть отрицательной.' })
  @Max(MAX_PRICE_KOP, { message: 'Проверьте цену: больше 10 млн ₽.' })
  priceKop?: number;
}

export class ImportDto {
  @ApiProperty({ type: [ImportRowDto] })
  @IsArray()
  @ArrayNotEmpty({ message: 'В файле нет услуг.' })
  @ArrayMaxSize(500, { message: 'За один раз — не больше 500 услуг.' })
  @ValidateNested({ each: true })
  @Type(() => ImportRowDto)
  rows!: ImportRowDto[];

  @ApiProperty({ description: 'С какой даты действуют цены из файла' })
  @Matches(DAY, { message: 'Укажите дату, с которой действуют цены.' })
  @IsDateString({ strict: true }, { message: 'Укажите дату, с которой действуют цены.' })
  pricesFrom!: string;

  @ApiProperty({ description: 'true — только показать, что изменится' })
  @IsBoolean()
  dryRun!: boolean;
}

export class CategoryDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiPropertyOptional({ enum: DIRECTIONS, enumName: 'Direction' }) direction?: Direction;
}

export class PriceDto {
  @ApiProperty() from!: string;
  @ApiProperty() priceKop!: number;
  @ApiPropertyOptional({ description: 'Кто назначил' }) who?: string;
}

/** Услуга для управляющей: с черновиками, историей цен и списком пробелов. */
export class PricelistServiceDto {
  @ApiProperty() id!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ enum: SERVICE_STATES, enumName: 'ServiceState' }) state!: ServiceState;
  @ApiPropertyOptional() code?: string;
  @ApiProperty() name!: string;
  @ApiProperty() categoryId!: string;
  @ApiPropertyOptional() nmuCode?: string;
  @ApiPropertyOptional() durationMin?: number;
  @ApiPropertyOptional({ enum: IDS_KINDS, enumName: 'IdsKind' }) idsKind?: IdsKind;
  @ApiPropertyOptional() specialty?: string;
  @ApiProperty() consultation!: boolean;
  @ApiPropertyOptional() summary?: string;
  @ApiPropertyOptional() doctorNote?: string;
  @ApiProperty({ type: [String] }) includes!: string[];
  @ApiPropertyOptional({ description: 'Цена на сегодня' }) priceKop?: number;
  @ApiProperty({ type: [PriceDto], description: 'История и будущие цены, поздние сверху' }) prices!: PriceDto[];
  @ApiProperty({ type: [String], description: 'Без чего услугу нельзя включить' }) missing!: string[];
  @ApiProperty({ type: [String], description: 'Включить можно, но данных не хватает для отчётов и документов' }) warnings!: string[];
}

/** Услуга для записи, плана и приёма. */
export class ServiceDto {
  @ApiProperty() id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty() category!: string;
  @ApiProperty() durationMin!: number;
  @ApiProperty({ description: 'Цена на сегодня по часам клиники' }) priceKop!: number;
  @ApiProperty({ enum: IDS_KINDS, enumName: 'IdsKind' }) idsKind!: IdsKind;
  @ApiPropertyOptional() specialty?: string;
  @ApiProperty() consultation!: boolean;
  @ApiPropertyOptional() summary?: string;
  @ApiPropertyOptional() doctorNote?: string;
  @ApiProperty({ type: [String] }) includes!: string[];
  @ApiProperty({ description: 'В архиве: нужна старым планам и визитам, выбрать заново нельзя' }) archived!: boolean;
}

export const IMPORT_ACTIONS = ['create', 'update', 'same', 'error'] as const;
export type ImportAction = (typeof IMPORT_ACTIONS)[number];
export class ImportRowResultDto {
  @ApiProperty() row!: number;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: IMPORT_ACTIONS, enumName: 'ImportAction' }) action!: ImportAction;
  @ApiProperty({ type: [String], description: 'Что изменится, или в чём ошибка' }) notes!: string[];
}
export class ImportResultDto {
  @ApiProperty({ type: [ImportRowResultDto] }) rows!: ImportRowResultDto[];
  @ApiProperty({ type: [String] }) newCategories!: string[];
}

export class IdDto {
  @ApiProperty() id!: string;
}
