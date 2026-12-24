import { ApiProperty, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayUnique, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsObject, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { Trim } from '../../common/text';

export const SEXES = ['М', 'Ж', ''] as const;
export const IDS_KINDS = ['therapy', 'endo', 'ortho', 'surgery', 'hygiene'] as const;
export type IdsKind = (typeof IDS_KINDS)[number];
const SIGNED_KINDS = ['contract', 'pd_consent', 'reminders_consent', 'ids_therapy', 'ids_endo', 'ids_ortho', 'ids_surgery', 'ids_hygiene'] as const;
export type SignedKind = (typeof SIGNED_KINDS)[number];
const DOCUMENT_KINDS = [...SIGNED_KINDS, 'health_form'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export const MARKER_CODES = ['complaint', 'medical', 'first', 'debt', 'child', 'vip', 'staff', 'mobility', 'anxious', 'no_calls'] as const;
export type MarkerCode = (typeof MARKER_CODES)[number];
/** Что пациент может указать сам в киоске и приложении. ФИО и дату рождения после создания карточки меняет только клиника. */
export const SUBMISSION_FIELDS = ['phone', 'email', 'address', 'passport', 'passportIssued', 'inn', 'sex', 'representative'] as const;
export type SubmissionField = (typeof SUBMISSION_FIELDS)[number];

const NAME_MAX = { message: 'Фамилия, имя и отчество: не больше 100 знаков каждое.' };
const LONG = { message: 'Слишком длинное значение: не больше 300 знаков.' };
/** Не передано — не проверяем. null, в отличие от IsOptional, не проходит. */
const IfSent = () => ValidateIf((_, v) => v !== undefined);
const IfFilled = () => ValidateIf((_, v) => v !== undefined && v !== '');

export class RepresentativeDto {
  @ApiProperty()
  @Trim()
  @IsString({ message: 'Укажите ФИО представителя.' })
  @MinLength(1, { message: 'Укажите ФИО представителя.' })
  @MaxLength(300, LONG)
  fullName!: string;

  @ApiProperty({ description: 'Паспорт и основание: родитель, опекун' })
  @Trim()
  @IsString({ message: 'Укажите документ представителя.' })
  @MinLength(1, { message: 'Укажите документ представителя.' })
  @MaxLength(300, LONG)
  document!: string;
}

/** Поле не передано — не меняется, пустая строка — очищается. */
export class PatientDataDto {
  @ApiPropertyOptional({ description: 'Российский номер в любом виде, хранится как +79001234567' })
  @IfSent()
  @IsString()
  phone?: string;

  @ApiPropertyOptional()
  @Trim()
  @IfFilled()
  @IsEmail({}, { message: 'Проверьте адрес почты.' })
  email?: string;

  @ApiPropertyOptional()
  @Trim()
  @IfSent()
  @IsString()
  @MaxLength(300, LONG)
  address?: string;

  @ApiPropertyOptional({ description: 'Серия и номер' })
  @Trim()
  @IfSent()
  @IsString()
  @MaxLength(100, { message: 'Паспорт: не больше 100 знаков.' })
  passport?: string;

  @ApiPropertyOptional({ description: 'Кем и когда выдан' })
  @Trim()
  @IfSent()
  @IsString()
  @MaxLength(300, LONG)
  passportIssued?: string;

  @ApiPropertyOptional()
  @Trim()
  @IfFilled()
  @Matches(/^\d{12}$/, { message: 'ИНН физлица — 12 цифр' })
  inn?: string;

  @ApiPropertyOptional({ enum: SEXES })
  @IfSent()
  @IsIn(SEXES, { message: 'Проверьте пол пациента.' })
  sex?: (typeof SEXES)[number];

  @ApiPropertyOptional({ type: RepresentativeDto, nullable: true, description: 'null — представитель больше не нужен' })
  @IsOptional()
  @ValidateNested()
  @Type(() => RepresentativeDto)
  representative?: RepresentativeDto | null;
}

export class UpdatePatientDto extends PatientDataDto {
  @ApiPropertyOptional()
  @Trim()
  @IfSent()
  @IsString()
  @MinLength(1, { message: 'Укажите фамилию.' })
  @MaxLength(100, NAME_MAX)
  lastName?: string;

  @ApiPropertyOptional()
  @Trim()
  @IfSent()
  @IsString()
  @MinLength(1, { message: 'Укажите имя.' })
  @MaxLength(100, NAME_MAX)
  firstName?: string;

  @ApiPropertyOptional()
  @Trim()
  @IfSent()
  @IsString()
  @MaxLength(100, NAME_MAX)
  middleName?: string;

  @ApiPropertyOptional({ format: 'date' })
  @IfSent()
  @IsString()
  birthDate?: string;
}

export class NewPatientDto {
  @ApiProperty()
  @Trim()
  @IsString({ message: 'Укажите фамилию.' })
  @MinLength(1, { message: 'Укажите фамилию.' })
  @MaxLength(100, NAME_MAX)
  lastName!: string;

  @ApiProperty()
  @Trim()
  @IsString({ message: 'Укажите имя.' })
  @MinLength(1, { message: 'Укажите имя.' })
  @MaxLength(100, NAME_MAX)
  firstName!: string;

  @ApiPropertyOptional()
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(100, NAME_MAX)
  middleName?: string;

  @ApiProperty()
  @IsString({ message: 'Укажите телефон.' })
  phone!: string;

  @ApiProperty({ format: 'date' })
  @IsString({ message: 'Укажите дату рождения.' })
  birthDate!: string;

  @ApiPropertyOptional({ description: 'Сотрудник видел предупреждение о дубле и создаёт новую карточку' })
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

export class MarkersInputDto {
  @ApiProperty({ enum: MARKER_CODES, isArray: true, enumName: 'MarkerCode', description: 'Все ручные маркеры пациента' })
  @IsArray({ message: 'Передайте список маркеров.' })
  @ArrayUnique({ message: 'Маркер указан дважды.' })
  @IsIn(MARKER_CODES, { each: true, message: 'Неизвестный маркер.' })
  markers!: MarkerCode[];
}

export class ComplaintInputDto {
  @ApiProperty()
  @Trim()
  @IsString({ message: 'Опишите жалобу.' })
  @MinLength(1, { message: 'Опишите жалобу.' })
  @MaxLength(1000, { message: 'Жалоба: не больше 1000 знаков.' })
  text!: string;
}

export class ResolveComplaintDto {
  @ApiProperty()
  @Trim()
  @IsString({ message: 'Укажите, почему жалоба закрыта.' })
  @MinLength(1, { message: 'Укажите, почему жалоба закрыта.' })
  @MaxLength(300, { message: 'Причина: не больше 300 знаков.' })
  reason!: string;
}

export class MarkDocumentDto {
  @ApiProperty({ enum: SIGNED_KINDS, enumName: 'SignedDocumentKind' })
  @IsIn(SIGNED_KINDS, { message: 'Этот документ так не отмечается.' })
  kind!: SignedKind;

  @ApiProperty({ enum: ['sign', 'scan'] })
  @IsIn(['sign', 'scan'], { message: 'Неизвестное действие с документом.' })
  action!: 'sign' | 'scan';
}

export class HealthAnswerDto {
  @ApiProperty({ enum: ['yes', 'no', 'unknown'] }) value!: 'yes' | 'no' | 'unknown';
  @ApiPropertyOptional() detail?: string;
}
const answersSchema = { type: 'object', additionalProperties: { $ref: getSchemaPath(HealthAnswerDto) } } as const;

export class HealthFormInputDto {
  @ApiProperty({ ...answersSchema, description: 'Ответ на каждый вопрос анкеты по его коду' })
  @IsObject({ message: 'Ответьте на все вопросы анкеты и уточните ответы «да».' })
  answers!: Record<string, HealthAnswerDto>;
}

export class ConfirmHealthFormDto {
  @ApiProperty({ description: 'Версия, которую врач видел на экране' })
  @IsInt({ message: 'Обновите карточку и подтвердите анкету ещё раз.' })
  version!: number;
}

export class AlertInputDto {
  @ApiProperty()
  @Trim()
  @IsString({ message: 'Опишите предупреждение.' })
  @MinLength(1, { message: 'Опишите предупреждение.' })
  @MaxLength(300, { message: 'Предупреждение: не больше 300 знаков.' })
  text!: string;
}

export class RemoveAlertDto {
  @ApiProperty()
  @Trim()
  @IsString({ message: 'Укажите, почему предупреждение снято.' })
  @MinLength(1, { message: 'Укажите, почему предупреждение снято.' })
  @MaxLength(300, { message: 'Причина: не больше 300 знаков.' })
  reason!: string;
}

export class ReviewSubmissionDto {
  @ApiProperty({ enum: SUBMISSION_FIELDS, isArray: true, enumName: 'SubmissionField', description: 'Поля, которые администратор сверил и принял. Остальные отклоняются' })
  @IsArray({ message: 'Отметьте, какие данные верны.' })
  @ArrayUnique()
  @IsIn(SUBMISSION_FIELDS, { each: true, message: 'Неизвестное поле.' })
  accept!: SubmissionField[];

  @ApiPropertyOptional({ description: 'Обязательна, если не принято ни одно поле' })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(300, { message: 'Причина: не больше 300 знаков.' })
  note?: string;
}

// ------------------------------------------------------------------ ответы

export class ComplaintDto {
  @ApiProperty() id!: string;
  @ApiProperty() text!: string;
  @ApiProperty({ enum: ['active', 'resolved'] }) status!: 'active' | 'resolved';
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() createdBy!: string;
  @ApiPropertyOptional() appointmentId?: string;
  @ApiPropertyOptional({ format: 'date-time' }) resolvedAt?: string;
  @ApiPropertyOptional() resolveReason?: string;
}

export class PatientDocumentDto {
  @ApiProperty({ enum: DOCUMENT_KINDS, enumName: 'DocumentKind' }) kind!: DocumentKind;
  @ApiPropertyOptional({ format: 'date-time' }) signedAt?: string;
  @ApiPropertyOptional() signedBy?: string;
  @ApiProperty({ description: 'Сотрудник отметил, что скан есть. Самого файла в системе пока нет' }) scanAttached!: boolean;
}

export class HealthFormDto {
  @ApiProperty() version!: number;
  @ApiProperty(answersSchema) answers!: Record<string, HealthAnswerDto>;
  @ApiProperty({ format: 'date-time' }) filledAt!: string;
  @ApiProperty({ enum: ['patient_online', 'doctor'] }) source!: 'patient_online' | 'doctor';
  @ApiProperty() filledBy!: string;
  @ApiPropertyOptional({ format: 'date-time' }) confirmedAt?: string;
  @ApiPropertyOptional() confirmedBy?: string;
}

export class DoctorAlertDto {
  @ApiProperty() id!: string;
  @ApiProperty() text!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() createdBy!: string;
}

export class PatientDto {
  @ApiProperty() id!: string;
  @ApiProperty() lastName!: string;
  @ApiProperty() firstName!: string;
  @ApiProperty() middleName!: string;
  @ApiProperty({ format: 'date' }) birthDate!: string;
  @ApiProperty({ enum: SEXES }) sex!: (typeof SEXES)[number];
  @ApiProperty() phone!: string;
  @ApiProperty() cardNo!: string;
  @ApiProperty() source!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiPropertyOptional() passport?: string;
  @ApiPropertyOptional() passportIssued?: string;
  @ApiPropertyOptional() address?: string;
  @ApiPropertyOptional() email?: string;
  @ApiPropertyOptional() inn?: string;
  @ApiPropertyOptional({ type: RepresentativeDto }) representative?: RepresentativeDto;
  @ApiProperty({ type: [String], description: 'Все действующие предупреждения: из анкеты и от врача. Пусто без patient.medical.view' }) medicalAlerts!: string[];
  @ApiProperty({ type: [DoctorAlertDto], description: 'Внесены врачом, анкета их не меняет. Пусто без patient.medical.view' }) doctorAlerts!: DoctorAlertDto[];
  @ApiPropertyOptional({ type: HealthFormDto, description: 'Последняя анкета. Только с patient.medical.view' }) healthForm?: HealthFormDto;
  @ApiProperty({ enum: ['telegram', 'sms'], nullable: true, type: String }) reminderChannel!: 'telegram' | 'sms' | null;
  @ApiProperty({ type: [PatientDocumentDto] }) documents!: PatientDocumentDto[];
  @ApiProperty({ enum: MARKER_CODES, isArray: true, enumName: 'MarkerCode', description: 'Ручные маркеры' }) markers!: MarkerCode[];
  @ApiProperty({ type: [ComplaintDto] }) complaints!: ComplaintDto[];
  @ApiProperty() advanceKop!: number;
}

export class SubmissionDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ['link', 'kiosk', 'app'] }) channel!: 'link' | 'kiosk' | 'app';
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: PatientDataDto }) data!: PatientDataDto;
}

export class PatientSummaryDto {
  @ApiProperty({ type: PatientDto }) patient!: PatientDto;
  @ApiProperty({ enum: MARKER_CODES, isArray: true, enumName: 'MarkerCode', description: 'Системные и ручные, по важности' }) markers!: MarkerCode[];
  @ApiProperty({ description: 'Всегда false без patient.card.view' }) hasMedicalAlert!: boolean;
  @ApiProperty() debtKop!: number;
  @ApiProperty() advanceKop!: number;
  @ApiPropertyOptional({ type: SubmissionDto, description: 'Пациент заполнил сам, ждёт проверки. Только с patient.edit' }) submission?: SubmissionDto;
}

export class ComplaintBriefDto {
  @ApiProperty() text!: string;
}

export class PatientListItemDto {
  @ApiProperty() id!: string;
  @ApiProperty() fullName!: string;
  @ApiProperty() phone!: string;
  @ApiProperty({ format: 'date' }) birthDate!: string;
  @ApiProperty() debtKop!: number;
  @ApiProperty() advanceKop!: number;
  @ApiProperty() cardNo!: string;
  @ApiProperty({ enum: MARKER_CODES, isArray: true, enumName: 'MarkerCode' }) markers!: MarkerCode[];
  @ApiPropertyOptional({ type: ComplaintBriefDto }) activeComplaint?: ComplaintBriefDto;
}

export class TimelineEventDto {
  @ApiProperty() id!: string;
  @ApiProperty({ format: 'date-time' }) at!: string;
  @ApiProperty({ enum: ['visit', 'payment', 'plan', 'document'] }) type!: 'visit' | 'payment' | 'plan' | 'document';
  @ApiProperty() text!: string;
  @ApiProperty() who!: string;
  @ApiPropertyOptional() amountKop?: number;
  @ApiPropertyOptional({ description: 'Второстепенное событие' }) muted?: boolean;
}

export class MarkerTypeDto {
  @ApiProperty({ enum: MARKER_CODES, enumName: 'MarkerCode' }) code!: MarkerCode;
  @ApiProperty() label!: string;
  @ApiProperty() short!: string;
  @ApiProperty({ enum: ['neutral', 'info', 'ok', 'warn', 'danger', 'teal', 'purple'] }) tone!: 'neutral' | 'info' | 'ok' | 'warn' | 'danger' | 'teal' | 'purple';
  @ApiProperty() system!: boolean;
}
