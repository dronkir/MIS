import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayNotEmpty, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { Trim } from '../../common/text';
import { IsDay } from '../../common/validation';
import { MARKER_CODES, type MarkerCode } from '../patients/patients.dto';

export const STATUSES = ['booked', 'confirmed', 'arrived', 'in_chair', 'completed', 'no_show', 'cancelled'] as const;
export type AppointmentStatus = (typeof STATUSES)[number];
export const PAYMENT_STATES = ['none', 'unpaid', 'partial', 'paid', 'credited'] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

const PERIOD = { message: 'Проверьте период и длительность.' };
const WAIT_DATE = { message: 'Укажите дату.' };
const DURATION = { message: 'Длительность визита — от 5 минут до 8 часов.' };
const START = { message: 'Укажите дату и время визита.' };
const VERSION = { message: 'Обновите расписание и повторите.' };
const NO_PATIENT = { message: 'Выберите пациента или создайте нового.' };
const NO_ROOM = { message: 'Кабинет не найден.' };
const NO_DOCTOR = { message: 'Врач не найден.' };
const NOTE_MAX = 2000;
const NOTE = { message: `Комментарий: не больше ${NOTE_MAX} знаков.` };
const TASK_TYPE = { message: 'Укажите тип задачи.' };

/** Момент с часовым поясом: без него сервер и рабочее место поймут время по-разному. */
const IsMoment = () => (target: object, key: string) => {
  IsISO8601({ strict: true }, START)(target, key);
  Matches(/T\d{2}:\d{2}(:00(\.0+)?)?(Z|[+-]\d{2}:\d{2})$/, START)(target, key);
};

// ---------------------------------------------------------------- запросы

export class PeriodQueryDto {
  @ApiProperty({ format: 'date', description: 'Первый день, время клиники' })
  @IsDay(PERIOD)
  from!: string;

  @ApiProperty({ format: 'date', description: 'Последний день включительно, не больше 62 дней' })
  @IsDay(PERIOD)
  to!: string;
}

export class LoadQueryDto extends PeriodQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID(undefined, NO_DOCTOR)
  doctorId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  specialty?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID(undefined, NO_ROOM)
  roomId?: string;
}

export class FreeDaysQueryDto extends PeriodQueryDto {
  @ApiProperty()
  @Type(() => Number)
  @IsInt(PERIOD)
  @Min(5, DURATION)
  @Max(480, DURATION)
  durationMin!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  specialty?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID(undefined, NO_DOCTOR)
  doctorId?: string;

  @ApiPropertyOptional({ description: 'Перенос: этот визит не занимает своё время, а прежнее время не предлагается' })
  @IsOptional()
  @IsUUID(undefined, { message: 'Визит не найден.' })
  movingId?: string;
}

export class DayQueryDto {
  @ApiProperty({ format: 'date' })
  @IsDay({ message: 'Проверьте дату.' })
  date!: string;
}

class SlotDto {
  @ApiProperty()
  @IsUUID(undefined, NO_ROOM)
  roomId!: string;

  @ApiProperty({ format: 'date-time' })
  @IsMoment()
  start!: string;

  @ApiProperty({ minimum: 5, maximum: 480 })
  @IsInt(DURATION)
  @Min(5, DURATION)
  @Max(480, DURATION)
  durationMin!: number;
}

export class VisitComplaintDto {
  @ApiProperty()
  @Trim()
  @IsString()
  @MaxLength(1000, { message: 'Жалоба: не больше 1000 знаков.' })
  text!: string;
}

export class NewAppointmentDto extends SlotDto {
  @ApiProperty()
  @IsUUID(undefined, NO_PATIENT)
  patientId!: string;

  @ApiProperty({ type: [String] })
  @IsArray({ message: 'Выберите услугу.' })
  @ArrayNotEmpty({ message: 'Выберите услугу.' })
  @ArrayMaxSize(20, { message: 'Слишком много услуг в одном визите.' })
  @ArrayUnique({ message: 'Услуга выбрана дважды.' })
  @IsUUID(undefined, { each: true, message: 'Выберите услугу.' })
  serviceIds!: string[];

  @ApiProperty({ description: 'Как визит назван в сетке: услуга, для позиции плана — с зубом' })
  @Trim()
  @IsString({ message: 'Выберите услугу.' })
  @MinLength(1, { message: 'Выберите услугу.' })
  @MaxLength(300, { message: 'Название визита: не больше 300 знаков.' })
  title!: string;

  @ApiProperty({ description: 'Действующее значение справочника источников' })
  @IsString({ message: 'Выберите источник из списка.' })
  source!: string;

  @ApiPropertyOptional({ type: VisitComplaintDto, description: 'Создаёт активную жалобу, привязанную к визиту' })
  @IsOptional()
  @ValidateNested()
  @Type(() => VisitComplaintDto)
  complaint?: VisitComplaintDto;

  @ApiPropertyOptional({ description: 'Строка листа ожидания, которую закрывает этот визит' })
  @IsOptional()
  @IsUUID(undefined, { message: 'Запись листа ожидания не найдена.' })
  waitlistId?: string;

  @ApiPropertyOptional({ description: 'Визит в рамках плана лечения. Нужно право plan.view' })
  @IsOptional()
  @IsUUID(undefined, { message: 'План не найден у этого пациента.' })
  planId?: string;
}

export class RescheduleDto extends SlotDto {
  @ApiProperty()
  @IsInt(VERSION)
  version!: number;

  @ApiProperty({ description: 'Действующая причина переноса из справочника' })
  @IsString({ message: 'Укажите причину переноса.' })
  @MinLength(1, { message: 'Укажите причину переноса.' })
  reason!: string;
}

export class WaitlistTargetDto {
  @ApiProperty({ description: 'Действующий тип задачи из справочника' })
  @IsString(TASK_TYPE)
  @MinLength(1, TASK_TYPE)
  taskType!: string;

  @ApiProperty()
  @IsString({ message: 'Укажите специализацию.' })
  @MinLength(1, { message: 'Укажите специализацию.' })
  specialty!: string;

  @ApiPropertyOptional({ description: 'Пусто — любой врач специализации' })
  @IsOptional()
  @IsUUID(undefined, NO_DOCTOR)
  doctorId?: string;

  @ApiProperty({ format: 'date' })
  @IsDay(WAIT_DATE)
  date!: string;

  @ApiPropertyOptional()
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(NOTE_MAX, NOTE)
  note?: string;
}

export class NewWaitlistEntryDto extends WaitlistTargetDto {
  @ApiProperty()
  @IsUUID(undefined, { message: 'Выберите пациента.' })
  patientId!: string;

  @ApiPropertyOptional()
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'Жалоба: не больше 1000 знаков.' })
  complaint?: string;
}

export class MoveWaitlistEntryDto {
  @ApiProperty({ format: 'date' })
  @IsDay(WAIT_DATE)
  date!: string;
}

export class RemoveWaitlistEntryDto {
  @ApiProperty({ description: 'Действующая причина снятия из справочника' })
  @Trim()
  @IsString({ message: 'Укажите причину.' })
  @MinLength(1, { message: 'Укажите причину.' })
  reason!: string;

  @ApiPropertyOptional({ description: 'Для причины «Другое» обязателен' })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(NOTE_MAX, NOTE)
  comment?: string;
}

export const WAITLIST_SCOPES = ['open', 'closed', 'all'] as const;

export class WaitlistQueryDto {
  @ApiPropertyOptional({ enum: WAITLIST_SCOPES, description: 'По умолчанию open. Закрытые — последние 500' })
  @IsOptional()
  @IsIn(WAITLIST_SCOPES, { message: 'Неизвестный отбор листа ожидания.' })
  scope?: (typeof WAITLIST_SCOPES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID(undefined, { message: 'Пациент не найден.' })
  patientId?: string;
}

export class SetStatusDto {
  @ApiProperty({ enum: STATUSES, enumName: 'AppointmentStatus' })
  @IsIn(STATUSES, { message: 'Неизвестный статус визита.' })
  to!: AppointmentStatus;

  @ApiProperty()
  @IsInt(VERSION)
  version!: number;

  @ApiPropertyOptional({ description: 'Для отмены обязательна: действующая причина из справочника' })
  @IsOptional()
  @IsString()
  reason?: string;

  @ApiPropertyOptional({ type: WaitlistTargetDto, description: 'Только с отменой: визит отменяется и пациент вносится в лист вместе или ничего не меняется' })
  @IsOptional()
  @ValidateNested()
  @Type(() => WaitlistTargetDto)
  waitlist?: WaitlistTargetDto;
}

export class CancelRequestDto {
  @ApiProperty({ description: 'true — отменить визит, false — пациент придёт' })
  @IsBoolean({ message: 'Выберите: отменить визит или пациент придёт.' })
  accept!: boolean;
}

export class ScriptAckDto {
  @ApiProperty()
  @IsInt()
  version!: number;
}

// ----------------------------------------------------------------- ответы

export class VisitMoveDto {
  @ApiProperty({ format: 'date-time' }) at!: string;
  @ApiProperty({ format: 'date-time' }) fromStart!: string;
  @ApiProperty({ format: 'date-time' }) toStart!: string;
  @ApiProperty() reason!: string;
  @ApiPropertyOptional() who?: string;
}

export class ActiveComplaintDto {
  @ApiProperty() text!: string;
}

/** Состав зависит от прав: без patient.card.view нет услуг начатого приёма, плана и медпредупреждений. */
export class VisitCallDto {
  @ApiProperty({ format: 'date-time' }) at!: string;
  @ApiProperty({ description: 'Растёт с каждым приглашением' }) seq!: number;
}

export class VersionDto {
  @ApiProperty()
  @Type(() => Number)
  @IsInt({ message: 'Обновите экран.' })
  version!: number;
}

export class AppointmentViewDto {
  @ApiProperty() id!: string;
  @ApiProperty() patientId!: string;
  @ApiProperty() doctorId!: string;
  @ApiProperty() roomId!: string;
  @ApiProperty({ format: 'date-time' }) start!: string;
  @ApiProperty({ format: 'date-time' }) end!: string;
  @ApiProperty({ enum: STATUSES, enumName: 'AppointmentStatus' }) status!: AppointmentStatus;
  @ApiProperty() title!: string;
  @ApiProperty({ type: [String] }) serviceIds!: string[];
  @ApiPropertyOptional() source?: string;
  @ApiProperty({ description: 'До этого визита у пациента не было завершённых приёмов' }) firstVisit!: boolean;
  @ApiPropertyOptional() createdBy?: string;
  @ApiPropertyOptional({ format: 'date-time' }) cancelRequestedAt?: string;
  @ApiPropertyOptional({ format: 'date-time' }) confirmedAt?: string;
  @ApiPropertyOptional({ description: 'Пусто при confirmedAt — ответил сам пациент' }) confirmedBy?: string;
  @ApiPropertyOptional({ format: 'date-time' }) arrivedAt?: string;
  @ApiPropertyOptional({ type: VisitCallDto, description: 'Приглашён в кабинет через табло' }) called?: VisitCallDto;
  @ApiPropertyOptional({ format: 'date-time' }) startedAt?: string;
  @ApiPropertyOptional({ format: 'date-time' }) closedAt?: string;
  @ApiPropertyOptional() emergencyReason?: string;
  @ApiPropertyOptional({ format: 'date-time' }) treatmentDeclinedAt?: string;
  @ApiPropertyOptional() planId?: string;
  @ApiPropertyOptional() cancelReason?: string;
  @ApiPropertyOptional() cancelledBy?: string;
  @ApiPropertyOptional({ format: 'date-time' }) cancelledAt?: string;
  @ApiPropertyOptional({ type: [VisitMoveDto] }) reschedules?: VisitMoveDto[];
  @ApiProperty() version!: number;

  @ApiProperty() patientShortName!: string;
  @ApiProperty() patientFullName!: string;
  @ApiProperty() patientPhone!: string;
  @ApiProperty({ format: 'date' }) patientBirthDate!: string;
  @ApiProperty() hasMedicalAlert!: boolean;
  @ApiProperty({ enum: MARKER_CODES, isArray: true, enumName: 'MarkerCode' }) markers!: MarkerCode[];
  @ApiPropertyOptional({ type: ActiveComplaintDto }) activeComplaint?: ActiveComplaintDto;
  @ApiProperty({ enum: PAYMENT_STATES, enumName: 'PaymentState' }) payment!: PaymentState;
  @ApiProperty() dueKop!: number;
  @ApiProperty() adminDocsReady!: boolean;
  @ApiProperty({ type: [String], description: 'Каких ИДС не хватает на услуги визита' }) missingIds!: string[];
}

export class ShiftDto {
  @ApiProperty() doctorId!: string;
  @ApiProperty() roomId!: string;
  @ApiProperty({ format: 'date-time' }) start!: string;
  @ApiProperty({ format: 'date-time' }) end!: string;
}

export class RoomBlockDto {
  @ApiProperty() roomId!: string;
  @ApiProperty({ format: 'date-time' }) start!: string;
  @ApiProperty({ format: 'date-time' }) end!: string;
  @ApiProperty() reason!: string;
}

export class DayGridDto {
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty({ type: [AppointmentViewDto] }) appointments!: AppointmentViewDto[];
  @ApiProperty({ type: [ShiftDto] }) shifts!: ShiftDto[];
  @ApiProperty({ type: [RoomBlockDto] }) blocks!: RoomBlockDto[];
}

export class DayLoadDto {
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty() shiftMin!: number;
  @ApiProperty() busyMin!: number;
  @ApiProperty() visits!: number;
}

export class FreeSlotDto {
  @ApiProperty({ format: 'date-time' }) start!: string;
  @ApiProperty() doctorId!: string;
  @ApiProperty() roomId!: string;
}

export class FreeDayDto {
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty({ description: 'У подходящих врачей в этот день есть смена' }) working!: boolean;
  @ApiProperty({ type: [FreeSlotDto], description: 'Все возможные начала визита, шаг 15 минут' }) slots!: FreeSlotDto[];
  @ApiProperty({ description: 'Сколько таких визитов ещё поместится' }) capacity!: number;
}

export class CancelledVisitDto {
  @ApiProperty() appointmentId!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ format: 'date-time' }) start!: string;
}

export class WaitlistBookedVisitDto {
  @ApiProperty() appointmentId!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ format: 'date-time' }) start!: string;
}

/** Чем закончилась задача: записан на визит или снят с причиной. */
export class WaitlistClosedDto {
  @ApiProperty({ format: 'date-time' }) at!: string;
  @ApiProperty() by!: string;
  @ApiPropertyOptional() reason?: string;
  @ApiPropertyOptional() comment?: string;
  @ApiPropertyOptional({ type: WaitlistBookedVisitDto }) visit?: WaitlistBookedVisitDto;
}

export class WaitlistItemDto {
  @ApiProperty() id!: string;
  @ApiProperty() patientId!: string;
  @ApiProperty() patientName!: string;
  @ApiProperty() patientPhone!: string;
  @ApiProperty({ enum: MARKER_CODES, isArray: true, enumName: 'MarkerCode' }) markers!: MarkerCode[];
  @ApiPropertyOptional({ description: 'Нет у задач, внесённых до 30.12.2026' }) taskType?: string;
  @ApiProperty() specialty!: string;
  @ApiPropertyOptional() doctorId?: string;
  @ApiPropertyOptional() doctorName?: string;
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiPropertyOptional() complaint?: string;
  @ApiPropertyOptional() note?: string;
  @ApiPropertyOptional({ type: CancelledVisitDto }) cancelledVisit?: CancelledVisitDto;
  @ApiProperty({ enum: ['waiting', 'booked', 'removed'] }) status!: 'waiting' | 'booked' | 'removed';
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() createdBy!: string;
  @ApiPropertyOptional({ type: WaitlistClosedDto }) closed?: WaitlistClosedDto;
}

export class BookingScriptDto {
  @ApiProperty() version!: number;
  @ApiProperty() text!: string;
  @ApiProperty() firstVisitText!: string;
}

export class BookingInfoDto {
  @ApiProperty() clinicAddress!: string;
  @ApiProperty({ type: BookingScriptDto }) bookingScript!: BookingScriptDto;
}
