import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayNotEmpty, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { Trim } from '../../common/text';
import { IsDay } from '../../common/validation';
import { CancelledDto } from '../finance/finance.dto';

/** Совпадают с web/src/domain/materials.ts, проверяет test/finance-match-web.test.ts. */
export const WRITEOFF_USED = 'Расход на приёмах';
export const WRITEOFF_EXPIRED = 'Истёк срок годности';
export const WRITEOFF_REASONS = [WRITEOFF_USED, WRITEOFF_EXPIRED, 'Брак или бой', 'Недостача'];

/** Причина списания, которую ставит инвентаризация, и чем проводящий объясняет недостачу. */
export const WRITEOFF_SHORTAGE = 'Недостача';
export const SHORTAGE_CAUSES = ['Расход не записали', 'Брак или бой не оформили', 'Причина не установлена'];

export const ORDER_STATUSES = ['review', 'approved', 'partial', 'received', 'rejected', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const MOVE_KINDS = ['transfer', 'writeoff'] as const;
export type StockMoveKind = (typeof MOVE_KINDS)[number];
export const INVENTORY_STATUSES = ['draft', 'applied', 'cancelled'] as const;
export type InventoryStatus = (typeof INVENTORY_STATUSES)[number];

const NAME = { message: 'Заполните название, группу, единицу и упаковку.' };
const LONG = { message: 'Название: не больше 200 знаков.' };
const PACK = { message: 'В упаковке должна быть хотя бы одна единица.' };
const MIN_QTY = { message: 'Минимальный остаток: целое число от нуля.' };
const PACKS = { message: 'Количество упаковок: целое число больше нуля.' };
const QTY = { message: 'Укажите целое количество больше нуля.' };
const COUNTED = { message: 'Сколько на складе: целое число от нуля.' };
const NO_RESPONSIBLE = { message: 'Выберите ответственного.' };
const TOO_MANY = { message: 'Слишком большое количество.' };
const PRICE = { message: 'Укажите цену упаковки.' };
const TEXT = { message: 'Текст: не больше 300 знаков.' };
const NO_MATERIAL = { message: 'Материал не найден.' };
const NO_WAREHOUSE = { message: 'Склад не найден.' };
const REPEATED = { message: 'Один материал указан в нескольких строках: объедините их.' };
const EMPTY = { message: 'Добавьте хотя бы один материал.' };
const TOO_LONG = { message: 'Слишком много строк в одном документе.' };
const MAX_LINES = 200;
const MAX_PACKS = 10_000;

function IsName() {
  return (target: object, key: string) => {
    Trim()(target, key);
    IsString(NAME)(target, key);
    MinLength(1, NAME)(target, key);
    MaxLength(200, LONG)(target, key);
  };
}
function IsPacks() {
  return (target: object, key: string) => {
    IsInt(PACKS)(target, key);
    Min(1, PACKS)(target, key);
    Max(MAX_PACKS, TOO_MANY)(target, key);
  };
}

// ---------------------------------------------------------------- запросы

export class MaterialPatchDto {
  @ApiProperty({ maxLength: 200 }) @IsName() name!: string;
  @ApiProperty({ maxLength: 200, description: 'Группа в справочнике' }) @IsName() category!: string;

  @ApiProperty({ description: 'Минимум по клинике в единицах расхода' })
  @IsInt(MIN_QTY)
  @Min(0, MIN_QTY)
  @Max(100_000_000, TOO_MANY)
  minQty!: number;

  @ApiPropertyOptional({ description: 'Лекарство: при приёмке обязательны серия и срок' })
  @IsOptional()
  @IsBoolean()
  medicine?: boolean;
}

export class NewMaterialDto extends MaterialPatchDto {
  @ApiProperty({ maxLength: 200, description: 'Единица расхода. Потом не меняется' }) @IsName() unit!: string;
  @ApiProperty({ maxLength: 200 }) @IsName() packUnit!: string;

  @ApiProperty({ description: 'Единиц расхода в упаковке. Потом не меняется' })
  @IsInt(PACK)
  @Min(1, PACK)
  @Max(10_000, TOO_MANY)
  packSize!: number;
}

export class NewWarehouseDto {
  @ApiProperty({ maxLength: 100 })
  @Trim()
  @IsString({ message: 'Назовите склад.' })
  @MinLength(1, { message: 'Назовите склад.' })
  @MaxLength(100, { message: 'Название: не больше 100 знаков.' })
  name!: string;
}

export class NewOrderLineDto {
  @ApiProperty() @IsUUID(undefined, NO_MATERIAL) materialId!: string;
  @ApiProperty({ maximum: MAX_PACKS }) @IsPacks() packs!: number;
}

export class NewOrderDto {
  @ApiProperty({ maxLength: 200 })
  @Trim()
  @IsString({ message: 'Укажите поставщика.' })
  @MinLength(1, { message: 'Укажите поставщика.' })
  @MaxLength(200, LONG)
  supplier!: string;

  @ApiPropertyOptional({ maxLength: 300 })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(300, TEXT)
  comment?: string;

  @ApiProperty({ type: [NewOrderLineDto] })
  @IsArray(EMPTY)
  @ArrayNotEmpty(EMPTY)
  @ArrayMaxSize(MAX_LINES, TOO_LONG)
  @ArrayUnique((l: NewOrderLineDto) => l.materialId, REPEATED)
  @ValidateNested({ each: true })
  @Type(() => NewOrderLineDto)
  lines!: NewOrderLineDto[];
}

export class DecisionDto {
  @ApiProperty()
  @IsBoolean({ message: 'Укажите решение.' })
  approve!: boolean;

  @ApiPropertyOptional({ description: 'Обязательна при отказе', maxLength: 300 })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(300, TEXT)
  reason?: string;
}

export class NewSupplyLineDto {
  @ApiProperty() @IsUUID(undefined, NO_MATERIAL) materialId!: string;
  @ApiProperty({ maximum: MAX_PACKS }) @IsPacks() packs!: number;

  @ApiProperty({ description: 'Серия. Пусто — не указана; для лекарства обязательна', maxLength: 100 })
  @Trim()
  @IsString({ message: 'Серия указана неверно.' })
  @MaxLength(100, { message: 'Серия: не больше 100 знаков.' })
  lot!: string;

  @ApiPropertyOptional({ format: 'date', description: 'Годен до конца этого дня; для лекарства обязателен' })
  @IsOptional()
  @IsDay({ message: 'Срок годности указан неверно.' })
  expiry?: string;
}

export class NewSupplyDto {
  @ApiPropertyOptional({ description: 'Без заказа принимает только управляющая' })
  @IsOptional()
  @IsUUID(undefined, { message: 'Заказ не найден.' })
  orderId?: string;

  @ApiPropertyOptional({ description: 'Обязателен без заказа, иначе берётся из него', maxLength: 200 })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(200, LONG)
  supplier?: string;

  @ApiProperty({ maxLength: 100 })
  @Trim()
  @IsString({ message: 'Укажите номер накладной.' })
  @MinLength(1, { message: 'Укажите номер накладной.' })
  @MaxLength(100, { message: 'Номер накладной: не больше 100 знаков.' })
  invoiceNo!: string;

  @ApiProperty({ format: 'date' })
  @IsDay({ message: 'Укажите дату.' })
  date!: string;

  @ApiProperty() @IsUUID(undefined, NO_WAREHOUSE) warehouseId!: string;

  @ApiProperty({ type: [NewSupplyLineDto], description: 'Разные серии одного материала — разными строками' })
  @IsArray({ message: 'Укажите, что получено.' })
  @ArrayNotEmpty({ message: 'Укажите, что получено.' })
  @ArrayMaxSize(MAX_LINES, TOO_LONG)
  @ValidateNested({ each: true })
  @Type(() => NewSupplyLineDto)
  lines!: NewSupplyLineDto[];
}

export class LinePriceDto {
  @ApiProperty() @IsUUID(undefined, PRICE) lineId!: string;

  @ApiProperty()
  @IsInt(PRICE)
  @Min(1, PRICE)
  @Max(1_000_000_00, { message: 'Слишком большая цена упаковки.' })
  packPriceKop!: number;
}

export class CheckPricesDto {
  @ApiProperty({ type: [LinePriceDto], description: 'Цена каждой строки по накладной' })
  @IsArray(PRICE)
  @ArrayMaxSize(MAX_LINES, TOO_LONG)
  @ValidateNested({ each: true })
  @Type(() => LinePriceDto)
  prices!: LinePriceDto[];
}

export class NewMoveLineDto {
  @ApiProperty() @IsUUID(undefined, NO_MATERIAL) materialId!: string;

  @ApiProperty({ description: 'В единицах расхода' })
  @IsInt(QTY)
  @Min(1, QTY)
  @Max(100_000_000, TOO_MANY)
  qty!: number;
}

export class NewStockMoveDto {
  @ApiProperty({ enum: MOVE_KINDS, enumName: 'StockMoveKind' })
  @IsIn(MOVE_KINDS, { message: 'Неизвестный вид документа.' })
  kind!: StockMoveKind;

  @ApiProperty() @IsUUID(undefined, NO_WAREHOUSE) fromId!: string;

  @ApiPropertyOptional({ description: 'Только для перемещения' })
  @IsOptional()
  @IsUUID(undefined, NO_WAREHOUSE)
  toId?: string;

  @ApiPropertyOptional({ description: `Причина списания: ${WRITEOFF_REASONS.join(', ')}` })
  @IsOptional()
  @IsString()
  reason?: string;

  @ApiProperty({ type: [NewMoveLineDto] })
  @IsArray(EMPTY)
  @ArrayNotEmpty(EMPTY)
  @ArrayMaxSize(MAX_LINES, TOO_LONG)
  @ArrayUnique((l: NewMoveLineDto) => l.materialId, REPEATED)
  @ValidateNested({ each: true })
  @Type(() => NewMoveLineDto)
  lines!: NewMoveLineDto[];
}

export class BatchCountDto {
  @ApiProperty() @IsUUID(undefined, { message: 'Партия не найдена.' }) batchId!: string;

  @ApiProperty({ type: 'integer', nullable: true, description: 'Нет товара — 0; null стирает цифру' })
  @ValidateIf((c: BatchCountDto) => c.countedQty !== null)
  @IsInt(COUNTED)
  @Min(0, COUNTED)
  @Max(100_000_000, TOO_MANY)
  countedQty!: number | null;
}

export class NewInventoryDto {
  @ApiProperty() @IsUUID(undefined, NO_WAREHOUSE) warehouseId!: string;
  @ApiProperty() @IsUUID(undefined, NO_RESPONSIBLE) responsibleId!: string;

  @ApiPropertyOptional({ maxLength: 300 })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString(TEXT)
  @MaxLength(300, TEXT)
  comment?: string;
}

export class InventoryCountsDto {
  @ApiProperty({ type: [BatchCountDto], description: 'Только изменённые партии' })
  @IsArray(COUNTED)
  @ArrayMaxSize(5000, TOO_LONG)
  @ArrayUnique((c: BatchCountDto) => c.batchId, { message: 'Партия посчитана дважды.' })
  @ValidateNested({ each: true })
  @Type(() => BatchCountDto)
  counts!: BatchCountDto[];
}

export class ApplyInventoryDto {
  @ApiPropertyOptional({ description: `Обязательно, если есть недостача: ${SHORTAGE_CAUSES.join(', ')}` })
  @IsOptional()
  @IsIn(SHORTAGE_CAUSES, { message: 'Выберите, чем объясняется недостача.' })
  shortageCause?: string;
}

export class NewFoundBatchDto extends NewMoveLineDto {
  @ApiProperty({ description: 'Серия. Пусто — не указана; для лекарства обязательна', maxLength: 100 })
  @Trim()
  @IsString({ message: 'Серия указана неверно.' })
  @MaxLength(100, { message: 'Серия: не больше 100 знаков.' })
  lot!: string;

  @ApiPropertyOptional({ format: 'date', description: 'Можно и истёкший: партию ставят на учёт, чтобы списать' })
  @IsOptional()
  @IsDay({ message: 'Срок годности указан неверно.' })
  expiry?: string;
}

export class CreatedInventoryDto {
  @ApiProperty() id!: string;
}

// ---------------------------------------------------------------- ответы

const Price = () => ApiPropertyOptional({ description: 'Закупочная цена упаковки. Только с правом materials.cost.view' });

export class MaterialDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() category!: string;
  @ApiProperty() unit!: string;
  @ApiProperty() packUnit!: string;
  @ApiProperty() packSize!: number;
  @ApiProperty() minQty!: number;
  @ApiProperty() medicine!: boolean;
  @Price() packPriceKop?: number;
}

export class WarehouseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
}

export class BatchDto {
  @ApiProperty() id!: string;
  @ApiProperty() materialId!: string;
  @ApiProperty() warehouseId!: string;
  @ApiProperty() lot!: string;
  @ApiPropertyOptional({ format: 'date' }) expiry?: string;
  @ApiProperty() qty!: number;
  @ApiPropertyOptional() supplyLineId?: string;
  @ApiPropertyOptional({ description: 'Партия поставлена на учёт оприходованием' }) receiptLineId?: string;
  @Price() packPriceKop?: number;
}

export class OrderLineDto {
  @ApiProperty() materialId!: string;
  @ApiProperty() packs!: number;
  @ApiProperty() receivedPacks!: number;
  @Price() packPriceKop?: number;
}

export class MaterialOrderDto {
  @ApiProperty() id!: string;
  @ApiProperty() number!: string;
  @ApiProperty() supplier!: string;
  @ApiProperty({ enum: ORDER_STATUSES, enumName: 'MaterialOrderStatus' }) status!: OrderStatus;
  @ApiProperty({ type: [OrderLineDto] }) lines!: OrderLineDto[];
  @ApiPropertyOptional() comment?: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() createdBy!: string;
  @ApiPropertyOptional({ format: 'date-time' }) decidedAt?: string;
  @ApiPropertyOptional() decidedBy?: string;
  @ApiPropertyOptional({ description: 'Почему отклонён, отменён или закрыт с недопоставкой' }) reason?: string;
}

export class SupplyLineDto {
  @ApiProperty() id!: string;
  @ApiProperty() materialId!: string;
  @ApiProperty() packs!: number;
  @ApiProperty() lot!: string;
  @ApiPropertyOptional({ format: 'date' }) expiry?: string;
  @Price() packPriceKop?: number;
}

export class SupplyDto {
  @ApiProperty() id!: string;
  @ApiProperty() number!: string;
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty() supplier!: string;
  @ApiProperty() invoiceNo!: string;
  @ApiPropertyOptional() orderId?: string;
  @ApiProperty() warehouseId!: string;
  @ApiProperty({ type: [SupplyLineDto] }) lines!: SupplyLineDto[];
  @ApiProperty() createdBy!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiPropertyOptional({ format: 'date-time', description: 'Цены сверены с накладной' }) pricesCheckedAt?: string;
  @ApiPropertyOptional({ type: CancelledDto }) cancelled?: CancelledDto;
}

export class MoveLotDto {
  @ApiProperty() batchId!: string;
  @ApiPropertyOptional() toBatchId?: string;
  @ApiProperty() lot!: string;
  @ApiPropertyOptional({ format: 'date' }) expiry?: string;
  @ApiProperty() qty!: number;
}

export class MoveLineDto {
  @ApiProperty() materialId!: string;
  @ApiProperty() qty!: number;
  @ApiProperty({ type: [MoveLotDto], description: 'Из каких партий взято: первой та, что раньше истекает' }) lots!: MoveLotDto[];
}

export class StockMoveDto {
  @ApiProperty() id!: string;
  @ApiProperty() number!: string;
  @ApiProperty({ enum: MOVE_KINDS, enumName: 'StockMoveKind' }) kind!: StockMoveKind;
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty() fromId!: string;
  @ApiPropertyOptional() toId?: string;
  @ApiPropertyOptional() reason?: string;
  @ApiPropertyOptional({ description: 'Списание создано инвентаризацией' }) inventoryId?: string;
  @ApiPropertyOptional({ description: 'Чем объясняется недостача' }) cause?: string;
  @ApiProperty({ type: [MoveLineDto] }) lines!: MoveLineDto[];
  @ApiProperty() createdBy!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiPropertyOptional({ type: CancelledDto }) cancelled?: CancelledDto;
}

export class CountLineDto {
  @ApiProperty() batchId!: string;
  @ApiProperty() materialId!: string;
  @ApiProperty() lot!: string;
  @ApiPropertyOptional({ format: 'date' }) expiry?: string;
  @ApiPropertyOptional({ description: 'Учётный остаток. В черновике появляется, когда посчитаны все партии' }) expectedQty?: number;
  @ApiPropertyOptional({ description: 'Нет — партию ещё не посчитали' }) countedQty?: number;
  @ApiPropertyOptional({ description: 'После подсчёта партию двигали: посчитать заново' }) recount?: boolean;
  @Price() packPriceKop?: number;
}

export class FoundLineDto {
  @ApiProperty() id!: string;
  @ApiProperty() materialId!: string;
  @ApiProperty({ description: 'В единицах расхода' }) qty!: number;
  @ApiProperty() lot!: string;
  @ApiPropertyOptional({ format: 'date' }) expiry?: string;
  @Price() packPriceKop?: number;
}

export class StockReceiptLineDto extends FoundLineDto {
  @ApiPropertyOptional({ description: 'Излишек в известной партии. Нет — партия новая, её цену проверяет управляющая' }) batchId?: string;
}

export class StockReceiptDto {
  @ApiProperty() id!: string;
  @ApiProperty() number!: string;
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty() warehouseId!: string;
  @ApiProperty() inventoryId!: string;
  @ApiProperty({ type: [StockReceiptLineDto] }) lines!: StockReceiptLineDto[];
  @ApiProperty() createdBy!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiPropertyOptional({ format: 'date-time' }) pricesCheckedAt?: string;
}

export class DoneDto {
  @ApiProperty({ format: 'date-time' }) at!: string;
  @ApiProperty() by!: string;
}

export class InventoryDto {
  @ApiProperty() id!: string;
  @ApiProperty() number!: string;
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty() warehouseId!: string;
  @ApiProperty({ enum: INVENTORY_STATUSES, enumName: 'InventoryStatus' }) status!: InventoryStatus;
  @ApiProperty({ description: 'Подписывает ведомость' }) responsible!: string;
  @ApiPropertyOptional() comment?: string;
  @ApiProperty({ type: [CountLineDto] }) lines!: CountLineDto[];
  @ApiProperty({ type: [FoundLineDto], description: 'Партии, которых не было в учёте склада' }) found!: FoundLineDto[];
  @ApiPropertyOptional({ description: 'Оприходование излишков и найденного' }) receiptId?: string;
  @ApiPropertyOptional({ description: 'Списание недостачи' }) writeoffId?: string;
  @ApiProperty() createdBy!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiPropertyOptional({ type: DoneDto }) applied?: DoneDto;
  @ApiPropertyOptional({ type: CancelledDto }) cancelled?: CancelledDto;
}

export class ResponsibleDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
}

export class MaterialsDto {
  @ApiProperty({ type: [MaterialDto] }) materials!: MaterialDto[];
  @ApiProperty({ type: [WarehouseDto] }) warehouses!: WarehouseDto[];
  @ApiProperty({ type: [String] }) suppliers!: string[];
  @ApiProperty({ type: [BatchDto], description: 'Только с остатком' }) batches!: BatchDto[];
  @ApiProperty({ type: [MaterialOrderDto], description: 'Свежие сверху, как и остальные документы' }) orders!: MaterialOrderDto[];
  @ApiProperty({ type: [SupplyDto] }) supplies!: SupplyDto[];
  @ApiProperty({ type: [StockMoveDto] }) moves!: StockMoveDto[];
  @ApiProperty({ type: [InventoryDto] }) inventories!: InventoryDto[];
  @ApiProperty({ type: [StockReceiptDto] }) receipts!: StockReceiptDto[];
  @ApiProperty({ type: [ResponsibleDto], description: 'Кого можно назначить ответственным за инвентаризацию' }) responsibles!: ResponsibleDto[];
}
