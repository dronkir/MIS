import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayNotEmpty, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { Trim } from '../../common/text';
import { AppointmentViewDto } from '../schedule/schedule.dto';
import { FISCAL_ATTRIBUTES, type FiscalAttribute, MONEY_METHODS, type MoneyMethod, type TenderMethod } from './plan-payment';

const AMOUNT = { message: 'Сумма: целое число копеек больше нуля.' };
const REASON = { message: 'Укажите причину.' };
const MAX_KOP = 100_000_000_00;

function IsAmount() {
  return (target: object, key: string) => {
    IsInt(AMOUNT)(target, key);
    Min(1, AMOUNT)(target, key);
    Max(MAX_KOP, { message: 'Слишком большая сумма.' })(target, key);
  };
}
/** Сумма, которую сотрудник видел на экране. Ноль допустим. */
function IsSeenAmount() {
  return (target: object, key: string) => {
    IsInt(AMOUNT)(target, key);
    Min(0, AMOUNT)(target, key);
  };
}

// ---------------------------------------------------------------- запросы

export class TenderDto {
  @ApiProperty({ enum: [...MONEY_METHODS, 'advance'], enumName: 'TenderMethod' })
  @IsIn([...MONEY_METHODS, 'advance'], { message: 'Неизвестный способ оплаты.' })
  kind!: TenderMethod;

  @ApiProperty()
  @IsAmount()
  amountKop!: number;
}

export class MoneyTenderDto {
  @ApiProperty({ enum: MONEY_METHODS, enumName: 'MoneyMethod' })
  @IsIn(MONEY_METHODS, { message: 'Неизвестный способ оплаты.' })
  kind!: MoneyMethod;

  @ApiProperty()
  @IsAmount()
  amountKop!: number;
}

export class PayDto {
  @ApiProperty()
  @IsUUID(undefined, { message: 'Визит не найден.' })
  appointmentId!: string;

  @ApiPropertyOptional({ description: 'Типовая скидка или согласованная разовая' })
  @IsOptional()
  @IsUUID(undefined, { message: 'Скидка не найдена.' })
  discountId?: string;

  @ApiProperty({ type: [TenderDto] })
  @IsArray()
  @ArrayNotEmpty({ message: 'Укажите сумму оплаты.' })
  @ArrayMaxSize(4)
  @ArrayUnique((t: TenderDto) => t.kind, { message: 'Способ оплаты указан дважды.' })
  @ValidateNested({ each: true })
  @Type(() => TenderDto)
  tenders!: TenderDto[];

  @ApiProperty({ description: 'Сумма к оплате на экране, до скидки. Изменилась — оплата не проводится' })
  @IsSeenAmount()
  expectedDueKop!: number;

  @ApiPropertyOptional({ description: '«sms» или «email» — на контакт из карточки пациента; либо сам телефон или e-mail из карточки' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  eReceiptTo?: string;
}

export class CreditDto {
  @ApiProperty()
  @IsUUID(undefined, { message: 'Визит не найден.' })
  appointmentId!: string;
}

export class AdvanceDto {
  @ApiProperty()
  @IsUUID(undefined, { message: 'Пациент не найден.' })
  patientId!: string;

  @ApiProperty({ type: [MoneyTenderDto] })
  @IsArray()
  @ArrayNotEmpty({ message: 'Укажите сумму аванса.' })
  @ArrayMaxSize(3)
  @ArrayUnique((t: MoneyTenderDto) => t.kind, { message: 'Способ оплаты указан дважды.' })
  @ValidateNested({ each: true })
  @Type(() => MoneyTenderDto)
  tenders!: MoneyTenderDto[];

  @ApiProperty({ description: 'Аванс пациента на экране. Изменился — операция не проводится' })
  @IsSeenAmount()
  expectedAdvanceKop!: number;
}

export class RefundLineDto {
  @ApiPropertyOptional({ description: 'Пусто — возврат аванса' })
  @IsOptional()
  @IsUUID(undefined, { message: 'Услуга не найдена.' })
  renderedServiceId?: string;

  @ApiProperty()
  @IsAmount()
  amountKop!: number;
}

export class RefundDto {
  @ApiProperty()
  @IsUUID(undefined, { message: 'Оплата не найдена.' })
  paymentId!: string;

  @ApiProperty({ type: [RefundLineDto] })
  @IsArray()
  @ArrayNotEmpty({ message: 'Укажите, что возвращаем.' })
  @ArrayMaxSize(100)
  @ArrayUnique((l: RefundLineDto) => l.renderedServiceId, { message: 'Услуга указана дважды.' })
  @ValidateNested({ each: true })
  @Type(() => RefundLineDto)
  lines!: RefundLineDto[];

  @ApiProperty()
  @Trim()
  @IsString(REASON)
  @MinLength(1, REASON)
  @MaxLength(300, { message: 'Причина: не больше 300 знаков.' })
  reason!: string;

  @ApiProperty({ description: 'Сколько по этой оплате можно вернуть на экране. Изменилось — возврат не проводится' })
  @IsSeenAmount()
  expectedLeftKop!: number;
}

export class CloseShiftDto {
  @ApiProperty({ description: 'Номер смены на экране' })
  @IsInt()
  number!: number;
}

export class SelectRegisterDto {
  @ApiProperty()
  @IsUUID(undefined, { message: 'Касса не найдена.' })
  roomId!: string;
}

export class DiscountPresetInputDto {
  @ApiProperty()
  @Trim()
  @IsString({ message: 'Укажите название.' })
  @MinLength(1, { message: 'Укажите название.' })
  @MaxLength(60, { message: 'Название: не больше 60 знаков.' })
  name!: string;

  @ApiProperty()
  @IsInt({ message: 'Скидка: от 1 до 99 %.' })
  @Min(1, { message: 'Скидка: от 1 до 99 %.' })
  @Max(99, { message: 'Скидка: от 1 до 99 %.' })
  percent!: number;

  @ApiPropertyOptional({ description: 'Предел скидки на визит' })
  @IsOptional()
  @IsAmount()
  maxKop?: number;
}

export class PresetActiveDto {
  @ApiProperty()
  @IsBoolean()
  active!: boolean;
}

export class DiscountRequestInputDto {
  @ApiProperty()
  @IsUUID(undefined, { message: 'Визит не найден.' })
  appointmentId!: string;

  @ApiProperty()
  @IsInt({ message: 'Разовая скидка: от 1 до 50 %.' })
  @Min(1, { message: 'Разовая скидка: от 1 до 50 %.' })
  @Max(50, { message: 'Разовая скидка: от 1 до 50 %.' })
  percent!: number;

  @ApiProperty()
  @Trim()
  @IsString(REASON)
  @MinLength(1, REASON)
  @MaxLength(300, { message: 'Причина: не больше 300 знаков.' })
  reason!: string;
}

export class DiscountDecisionDto {
  @ApiProperty()
  @IsBoolean()
  approve!: boolean;
}

// ----------------------------------------------------------------- ответы

export class ToPayItemDto {
  @ApiProperty() appointmentId!: string;
  @ApiProperty() patientId!: string;
  @ApiProperty() patientName!: string;
  @ApiProperty() doctorName!: string;
  @ApiProperty() roomName!: string;
  @ApiProperty() roomId!: string;
  @ApiProperty({ format: 'date-time' }) closedAt!: string;
  @ApiProperty() visitDueKop!: number;
  @ApiProperty({ description: 'Долг за прошлое, который можно погасить вместе с визитом' }) debtKop!: number;
}

export class PaymentLineDto {
  @ApiProperty() renderedServiceId!: string;
  @ApiProperty() name!: string;
  @ApiPropertyOptional() tooth?: string;
  @ApiProperty() sourceNote!: string;
  @ApiProperty() dueKop!: number;
  @ApiProperty({ description: 'Услуга этого визита, ещё не переведённая в долг' }) today!: boolean;
}

export const REQUEST_STATUSES = ['pending', 'approved', 'declined'] as const;
export class VisitDiscountDto {
  @ApiProperty() id!: string;
  @ApiProperty() percent!: number;
  @ApiProperty({ enum: REQUEST_STATUSES }) status!: (typeof REQUEST_STATUSES)[number];
  @ApiPropertyOptional() decidedBy?: string;
}

export class PaymentContextDto {
  @ApiProperty({ type: AppointmentViewDto }) appointment!: AppointmentViewDto;
  @ApiProperty() doctorName!: string;
  @ApiProperty({ type: [PaymentLineDto] }) lines!: PaymentLineDto[];
  @ApiProperty() advanceKop!: number;
  @ApiPropertyOptional({ description: 'Без права patient.contacts.view — скрытая: «s•••@mail.ru»' }) patientEmail?: string;
  @ApiPropertyOptional({ type: VisitDiscountDto, description: 'Последний запрос разовой скидки на этот визит' }) discountRequest?: VisitDiscountDto;
}

export class ReceiptLineDto {
  @ApiProperty() name!: string;
  @ApiProperty() amountKop!: number;
  @ApiProperty() paidKop!: number;
  @ApiProperty({ enum: FISCAL_ATTRIBUTES, enumName: 'FiscalAttribute' }) attribute!: FiscalAttribute;
}
export class ReceiptTenderDto {
  @ApiProperty({ enum: MONEY_METHODS, enumName: 'MoneyMethod' }) method!: MoneyMethod;
  @ApiProperty() amountKop!: number;
}
export const RECEIPT_STATUSES = ['pending', 'done', 'needs_correction'] as const;
export class ReceiptDto {
  @ApiProperty() id!: string;
  @ApiProperty() number!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() patientId!: string;
  @ApiProperty({ description: 'Возврат денег пациенту' }) refund!: boolean;
  @ApiProperty({ type: [ReceiptLineDto] }) lines!: ReceiptLineDto[];
  @ApiProperty({ type: [ReceiptTenderDto], description: 'Деньги. Зачёт аванса сюда не входит' }) tenders!: ReceiptTenderDto[];
  @ApiProperty() advanceKop!: number;
  @ApiProperty({ enum: RECEIPT_STATUSES }) status!: (typeof RECEIPT_STATUSES)[number];
}

export class RefundableLineDto {
  @ApiPropertyOptional() renderedServiceId?: string;
  @ApiProperty() name!: string;
  @ApiProperty() leftKop!: number;
}
export class RefundableDto {
  @ApiProperty() paymentId!: string;
  @ApiProperty({ format: 'date-time' }) at!: string;
  @ApiProperty({ enum: ['payment', 'advance'] }) kind!: 'payment' | 'advance';
  @ApiProperty() leftKop!: number;
  @ApiProperty({ type: [RefundableLineDto] }) lines!: RefundableLineDto[];
  @ApiProperty({ type: [TenderDto], description: 'Куда вернутся деньги, по порядку' }) tenders!: TenderDto[];
}

export class DiscountPresetDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() percent!: number;
  @ApiPropertyOptional() maxKop?: number;
  @ApiProperty() active!: boolean;
}

export class DiscountRequestDto {
  @ApiProperty() id!: string;
  @ApiProperty() appointmentId!: string;
  @ApiProperty() patientName!: string;
  @ApiProperty() visitDueKop!: number;
  @ApiProperty() percent!: number;
  @ApiProperty() reason!: string;
  @ApiProperty() requestedBy!: string;
  @ApiProperty({ format: 'date-time' }) requestedAt!: string;
}
export class DiscountRequestedDto {
  @ApiProperty() requestId!: string;
}

export class CashShiftDto {
  @ApiProperty() open!: boolean;
  @ApiProperty() number!: number;
  @ApiProperty({ format: 'date-time' }) openedAt!: string;
  @ApiProperty() cashier!: string;
  @ApiProperty({ description: 'Больше 24 часов: касса чеки не пробьёт, смену надо закрыть' }) expired!: boolean;
}
export class RegisterDto {
  @ApiProperty({ description: 'Кабинет, где стоит касса' }) roomId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'Смена открыта' }) open!: boolean;
  @ApiProperty({ description: '«Моя касса» на этом рабочем месте' }) current!: boolean;
}
export class ClinicStatusDto {
  @ApiProperty({ type: CashShiftDto, nullable: true }) cashShift!: CashShiftDto | null;
  @ApiProperty() fiscalOnline!: boolean;
  @ApiProperty({ type: [RegisterDto], description: 'Смена и связь выше относятся к выбранной кассе' }) registers!: RegisterDto[];
  @ApiProperty() gatewayOnline!: boolean;
}

export class MethodSumsDto {
  @ApiProperty() cash!: number;
  @ApiProperty() card!: number;
  @ApiProperty() sbp!: number;
}
export class FiscalProblemDto {
  @ApiProperty() id!: string;
  @ApiProperty() number!: string;
  @ApiProperty() registerName!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() title!: string;
  @ApiPropertyOptional() patientName?: string;
  @ApiProperty() amountKop!: number;
  @ApiPropertyOptional() error?: string;
  @ApiProperty({ description: 'В очереди: чек печатается или чек коррекции уже отправлен' }) inProgress!: boolean;
}
export class ShiftTotalsDto {
  @ApiProperty() number!: number;
  @ApiProperty({ type: MethodSumsDto, description: 'Принято, копейки' }) received!: MethodSumsDto;
  @ApiProperty({ type: MethodSumsDto, description: 'Возвращено, копейки' }) refunded!: MethodSumsDto;
}
