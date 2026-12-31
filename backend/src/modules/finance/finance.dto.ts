import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { Trim } from '../../common/text';
import { IsDay } from '../../common/validation';

/** Совпадают с web/src/domain/finance.ts, проверяет test/finance-match-web.test.ts. */
export const MATERIALS_CATEGORY = 'Материалы';
export const FEE_CATEGORY = 'Комиссия банка';
export const PATIENT_CATEGORY = 'Оплаты пациентов';
export const OTHER_CATEGORY = 'Прочее';
export const INCOME_CATEGORIES = ['Взнос собственника', 'Заём или кредит', 'Возврат от поставщика', OTHER_CATEGORY];
export const EXPENSE_CATEGORIES = [
  MATERIALS_CATEGORY,
  'Лаборатория',
  'Аренда и коммунальные',
  'Зарплата',
  'Налоги и взносы',
  'Оборудование и ремонт',
  'Реклама',
  'Связь и программы',
  FEE_CATEGORY,
  'Холдинг',
  'Инвестиционные расходы',
  'Выплата собственнику',
  OTHER_CATEGORY,
];

export const ACCOUNT_KINDS = ['till', 'cash', 'transit', 'bank'] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];
export const FIN_KINDS = ['income', 'expense', 'transfer'] as const;
export type FinKind = (typeof FIN_KINDS)[number];

const MAX_KOP = 100_000_000_00;
const AMOUNT = { message: 'Укажите сумму больше нуля.' };
const FEE = { message: 'Комиссия указана неверно.' };
const ACCOUNT = { message: 'Счёт не найден.' };
const TEXT = { message: 'Текст: не больше 300 знаков.' };

// ---------------------------------------------------------------- запросы

export class NewFinOperationDto {
  @ApiProperty({ enum: FIN_KINDS, enumName: 'FinKind' })
  @IsIn(FIN_KINDS, { message: 'Неизвестный вид операции.' })
  kind!: FinKind;

  @ApiProperty({ format: 'date', description: 'Не в будущем и не в закрытом периоде' })
  @IsDay({ message: 'Укажите дату.' })
  date!: string;

  @ApiProperty()
  @IsUUID(undefined, ACCOUNT)
  accountId!: string;

  @ApiPropertyOptional({ description: 'Только для перемещения' })
  @IsOptional()
  @IsUUID(undefined, ACCOUNT)
  toAccountId?: string;

  @ApiProperty({ maximum: MAX_KOP })
  @IsInt(AMOUNT)
  @Min(1, AMOUNT)
  @Max(MAX_KOP, { message: 'Слишком большая сумма.' })
  amountKop!: number;

  @ApiPropertyOptional({ description: 'Комиссия банка при перемещении, сверх суммы со счёта-источника' })
  @IsOptional()
  @IsInt(FEE)
  @Min(0, FEE)
  @Max(MAX_KOP, FEE)
  feeKop?: number;

  @ApiPropertyOptional({ description: 'Статья. Обязательна, кроме перемещений' })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  category?: string;

  @ApiPropertyOptional({ description: 'От кого или кому. Для предоплаты за материалы — поставщик, обязателен', maxLength: 300 })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(300, TEXT)
  counterparty?: string;

  @ApiPropertyOptional({ maxLength: 300 })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(300, TEXT)
  comment?: string;

  @ApiPropertyOptional({ description: 'Какую поставку оплачиваем' })
  @IsOptional()
  @IsUUID(undefined, { message: 'Поставка не найдена.' })
  supplyId?: string;
}

export class ClosePeriodDto {
  @ApiProperty({ format: 'date', description: 'По этот день включительно. Только прошедшие дни' })
  @IsDay({ message: 'Укажите дату закрытия.' })
  through!: string;
}

// ---------------------------------------------------------------- ответы

/** Отмена документа: кто, когда и почему. */
export class CancelledDto {
  @ApiProperty({ format: 'date-time' }) at!: string;
  @ApiProperty() by!: string;
  @ApiProperty() reason!: string;
}

export class FinAccountDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ACCOUNT_KINDS, enumName: 'FinAccountKind', description: 'till — касса кабинета, у каждой свой счёт; transit — карты и СБП до зачисления банком' }) kind!: AccountKind;
  @ApiProperty() balanceKop!: number;
}

export class FinOperationDto {
  @ApiProperty() id!: string;
  @ApiProperty() number!: string;
  @ApiProperty({ enum: FIN_KINDS, enumName: 'FinKind' }) kind!: FinKind;
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty() accountId!: string;
  @ApiPropertyOptional() toAccountId?: string;
  @ApiProperty({ description: 'У дня, когда вернули больше, чем приняли, сумма отрицательная' }) amountKop!: number;
  @ApiPropertyOptional() category?: string;
  @ApiPropertyOptional() counterparty?: string;
  @ApiPropertyOptional() comment?: string;
  @ApiPropertyOptional() supplyId?: string;
  @ApiPropertyOptional({ description: 'Комиссия этого перемещения' }) transferId?: string;
  @ApiPropertyOptional({ description: 'Собрана из оплат пациентов за день: не правится и не отменяется' }) auto?: boolean;
  @ApiProperty() createdBy!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiPropertyOptional({ type: CancelledDto }) cancelled?: CancelledDto;
}

export class PayableDto {
  @ApiProperty() supplyId!: string;
  @ApiProperty() supplier!: string;
  @ApiProperty() invoiceNo!: string;
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty() totalKop!: number;
  @ApiProperty({ description: '0 — оплачена полностью' }) dueKop!: number;
  @ApiProperty({ description: 'Закрыто зачётом предоплаты' }) offsetKop!: number;
  @ApiProperty({ description: 'Цены сверены с накладной: без этого оплатить нельзя' }) checked!: boolean;
}

export class PrepaymentDto {
  @ApiProperty() supplier!: string;
  @ApiProperty() leftKop!: number;
}

export class FinanceDto {
  @ApiProperty({ format: 'date', description: 'С этого дня ведётся учёт' }) startDate!: string;
  @ApiProperty({ type: [FinAccountDto] }) accounts!: FinAccountDto[];
  @ApiProperty({ type: [FinOperationDto], description: 'Свежие сверху' }) operations!: FinOperationDto[];
  @ApiProperty({ type: [PayableDto] }) payables!: PayableDto[];
  @ApiProperty({ type: [PrepaymentDto], description: 'Ещё не зачтённые' }) prepayments!: PrepaymentDto[];
  @ApiProperty({ type: [String] }) suppliers!: string[];
  @ApiPropertyOptional({ format: 'date', description: 'Период закрыт по этот день включительно' }) closedThrough?: string;
}
