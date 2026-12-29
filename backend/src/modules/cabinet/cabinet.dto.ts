import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsInt, IsISO8601, IsNotEmptyObject, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { Trim } from '../../common/text';
import type { PatientChannel } from '../auth/actor';
import { HealthFormInputDto } from '../patients/patients.dto';
import { CONTRACT_FIELDS, type ContractField, type ContractForm } from './prep.rules';
import { COMPLAINT_MAX, VISIT_STATES, type VisitState } from './cabinet.rules';

const PHONE = { message: 'Укажите мобильный номер: на него придёт код.' };
const NAMES = { message: 'Укажите фамилию и имя.' };
const NAME_MAX = { message: 'Имя, фамилия и отчество: не больше 150 знаков.' };
const BIRTH = { message: 'Проверьте дату рождения.' };
const SLOT = { message: 'Выберите время.' };
const VERSION = { message: 'Обновите страницу и повторите.' };
const IsBirthDate = () => (target: object, key: string) => {
  Matches(/^\d{4}-\d{2}-\d{2}$/, BIRTH)(target, key);
  IsDateString({ strict: true }, BIRTH)(target, key);
};

export class SendCodeDto {
  @ApiProperty()
  @IsString(PHONE)
  @MaxLength(30, PHONE)
  phone!: string;

  @ApiProperty({ description: 'Согласие на обработку персональных данных' })
  @IsBoolean({ message: 'Подтвердите согласие на обработку персональных данных.' })
  consent!: boolean;
}

export class VerifyCodeDto {
  @ApiProperty()
  @IsString(PHONE)
  @MaxLength(30, PHONE)
  phone!: string;

  @ApiProperty()
  @Matches(/^\d{4}$/, { message: 'Код состоит из четырёх цифр.' })
  code!: string;

  @ApiPropertyOptional({ enum: ['site', 'mobile'], default: 'site', description: 'mobile: приложение пациента, сеанс живёт 90 дней без входа вместо 30 минут' })
  @IsOptional()
  @IsIn(['site', 'mobile'])
  client?: PatientChannel;
}

export class IdentifyDto {
  @ApiProperty({ format: 'date' })
  @IsBirthDate()
  birthDate!: string;
}

export class NewPersonDto extends IdentifyDto {
  @ApiProperty()
  @Trim()
  @IsString(NAMES)
  @MinLength(1, NAMES)
  @MaxLength(150, NAME_MAX)
  lastName!: string;

  @ApiProperty()
  @Trim()
  @IsString(NAMES)
  @MinLength(1, NAMES)
  @MaxLength(150, NAME_MAX)
  firstName!: string;

  @ApiPropertyOptional()
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(150, NAME_MAX)
  middleName?: string;

  @ApiPropertyOptional({ description: 'ФИО законного представителя, обязательно до 18 лет' })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(300, { message: 'ФИО представителя: не больше 300 знаков.' })
  representative?: string;

  @ApiProperty({ description: 'Согласие на напоминания по SMS' })
  @IsBoolean({ message: 'Укажите, присылать ли напоминания.' })
  reminders!: boolean;
}

export class CabinetSlotDto {
  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true }, SLOT)
  @Matches(/T\d{2}:\d{2}(:00(\.0+)?)?(Z|[+-]\d{2}:\d{2})$/, SLOT)
  start!: string;

  @ApiProperty()
  @IsUUID(undefined, SLOT)
  doctorId!: string;
}

class WithSlotDto {
  @ApiProperty({ type: CabinetSlotDto })
  @IsObject(SLOT)
  @IsNotEmptyObject(undefined, SLOT)
  @ValidateNested()
  @Type(() => CabinetSlotDto)
  slot!: CabinetSlotDto;
}

export class BookDto extends WithSlotDto {
  @ApiProperty({ description: 'Код услуги из /info' })
  @IsString()
  @MaxLength(30)
  offerId!: string;

  @ApiPropertyOptional()
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(COMPLAINT_MAX, { message: `Опишите короче: до ${COMPLAINT_MAX} знаков.` })
  complaint?: string;
}

export class VersionDto {
  @ApiProperty()
  @IsInt(VERSION)
  version!: number;
}

export class MoveDto extends WithSlotDto {
  @ApiProperty()
  @IsInt(VERSION)
  version!: number;
}

export class SlotsQueryDto {
  @ApiPropertyOptional({ description: 'Новая запись: пациент и услуга' })
  @IsOptional()
  @IsUUID(undefined, { message: 'Пациент не найден.' })
  personId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  offerId?: string;

  @ApiPropertyOptional({ description: 'Перенос этого визита' })
  @IsOptional()
  @IsUUID(undefined, { message: 'Запись не найдена.' })
  visitId?: string;
}

// ------------------------------------------------- приложение: подготовка к визиту

const FIELD = { message: 'Не больше 300 знаков.' };
const IsField = () => (target: object, key: string) => {
  Trim({ emptyAsUndefined: true })(target, key);
  IsOptional()(target, key);
  IsString()(target, key);
  MaxLength(300, FIELD)(target, key);
};
export class ContractFormDto implements Partial<ContractForm> {
  @ApiPropertyOptional() @IsField() passport?: string;
  @ApiPropertyOptional() @IsField() passportIssued?: string;
  @ApiPropertyOptional() @IsField() address?: string;
  @ApiPropertyOptional() @IsField() email?: string;
  @ApiPropertyOptional() @IsField() inn?: string;
  @ApiPropertyOptional({ enum: ['М', 'Ж'] }) @Trim({ emptyAsUndefined: true }) @IsOptional() @IsIn(['М', 'Ж'], { message: 'Укажите пол: он нужен для медкарты.' }) sex?: string;
  @ApiPropertyOptional({ description: 'ФИО законного представителя' }) @IsField() repName?: string;
  @ApiPropertyOptional({ description: 'Документ представителя' }) @IsField() repDoc?: string;
}
class WithConsentDto {
  @ApiProperty({ description: 'Согласие на обработку введённых данных' })
  @IsBoolean({ message: 'Подтвердите согласие на обработку персональных данных.' })
  consent!: boolean;
}
export class SubmitDataDto extends WithConsentDto {
  @ApiProperty({ type: ContractFormDto })
  @IsObject({ message: 'Заполните данные.' })
  @ValidateNested()
  @Type(() => ContractFormDto)
  data!: ContractFormDto;
}
export class SubmitHealthDto extends HealthFormInputDto {
  @ApiProperty({ description: 'Согласие на обработку введённых данных' })
  @IsBoolean({ message: 'Подтвердите согласие на обработку персональных данных.' })
  consent!: boolean;
}
export class RemindersDto {
  @ApiProperty()
  @IsBoolean({ message: 'Укажите, присылать ли напоминания.' })
  on!: boolean;
}
export class VisitPrepDto {
  @ApiProperty() visitId!: string;
  @ApiProperty({ format: 'date-time' }) start!: string;
  @ApiProperty({ enum: CONTRACT_FIELDS, isArray: true, description: 'Чего не хватает для договора' }) data!: ContractField[];
  @ApiProperty({ description: 'Данные отправлены, в клинике их ещё не сверили' }) sent!: boolean;
  @ApiProperty() signed!: boolean;
  @ApiProperty() minor!: boolean;
  @ApiProperty({ enum: ['М', 'Ж', ''] }) sex!: 'М' | 'Ж' | '';
  @ApiProperty({ description: 'Письменного согласия на обработку ПДн нет' }) consent!: boolean;
  @ApiProperty({ description: 'Анкеты здоровья нет или она устарела' }) health!: boolean;
}
export class PrepDto {
  @ApiPropertyOptional({ type: VisitPrepDto, description: 'Нет: предстоящих визитов нет' }) visit?: VisitPrepDto;
}

export class ProfileFieldsDto implements ContractForm {
  @ApiProperty({ description: 'Номер закрыт точками' }) passport!: string;
  @ApiProperty() passportIssued!: string;
  @ApiProperty() address!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ description: 'Номер закрыт точками' }) inn!: string;
  @ApiProperty({ enum: ['М', 'Ж', ''] }) sex!: 'М' | 'Ж' | '';
  @ApiProperty() repName!: string;
  @ApiProperty({ description: 'Номер закрыт точками' }) repDoc!: string;
}
export class ProfileHealthDto {
  @ApiProperty({ enum: ['missing', 'expired', 'ok'] }) status!: 'missing' | 'expired' | 'ok';
  @ApiPropertyOptional({ format: 'date-time' }) filledAt?: string;
}
export class PersonProfileDto {
  @ApiProperty() fullName!: string;
  @ApiProperty({ format: 'date' }) birthDate!: string;
  @ApiProperty() phone!: string;
  @ApiProperty() minor!: boolean;
  @ApiProperty({ type: ProfileFieldsDto, description: 'С учётом присланного: у полей из pending здесь новое значение' }) fields!: ProfileFieldsDto;
  @ApiProperty({ enum: CONTRACT_FIELDS, isArray: true, description: 'Присланы пациентом и ещё не сверены' }) pending!: ContractField[];
  @ApiProperty({ description: 'Письменного согласия на обработку ПДн нет' }) consent!: boolean;
  @ApiProperty({ type: ProfileHealthDto }) health!: ProfileHealthDto;
}

// ----------------------------------------------------------------- ответы

export class CabinetDoctorDto {
  @ApiProperty() id!: string;
  @ApiProperty() fullName!: string;
  @ApiProperty() specialty!: string;
  @ApiPropertyOptional() practiceSince?: number;
  @ApiPropertyOptional() bio?: string;
}
export class CabinetOfferDto {
  @ApiProperty() id!: string;
  @ApiProperty() title!: string;
  @ApiProperty() hint!: string;
  @ApiProperty() durationMin!: number;
  @ApiProperty() priceKop!: number;
  @ApiPropertyOptional() urgent?: boolean;
}
export class CabinetInfoDto {
  @ApiProperty({ format: 'date-time' }) now!: string;
  @ApiProperty() clinicPhone!: string;
  @ApiProperty() clinicAddress!: string;
  @ApiProperty({ type: [CabinetDoctorDto] }) doctors!: CabinetDoctorDto[];
  @ApiProperty({ type: [CabinetOfferDto] }) offers!: CabinetOfferDto[];
  @ApiProperty({ description: 'Код показывается на экране, SMS не уходит. Только для проверки' }) testMode!: boolean;
  @ApiPropertyOptional({ description: 'Приложение старше этой версии просит обновиться' }) minAppVersion?: string;
}
export class CodeSentDto {
  @ApiProperty() resendInSec!: number;
  @ApiPropertyOptional({ description: 'Только в режиме проверки' }) demoCode?: string;
}
export class SessionTokenDto {
  @ApiProperty({ description: 'Передаётся в заголовке Authorization: Bearer' }) token!: string;
}
export class CabinetPersonDto {
  @ApiProperty() id!: string;
  @ApiProperty({ description: 'Имя и первая буква фамилии' }) name!: string;
  @ApiProperty() child!: boolean;
}
export class CabinetSessionDto {
  @ApiProperty() phone!: string;
  @ApiProperty({ type: [CabinetPersonDto], description: 'Пусто: номер подтверждён, пациент ещё не назван' }) people!: CabinetPersonDto[];
}
export class IdentifiedDto {
  @ApiProperty() found!: boolean;
}
export class CabinetVisitDto {
  @ApiProperty() id!: string;
  @ApiProperty({ format: 'date-time' }) start!: string;
  @ApiProperty({ format: 'date-time' }) end!: string;
  @ApiProperty() title!: string;
  @ApiProperty() doctorId!: string;
  @ApiProperty({ enum: VISIT_STATES }) state!: VisitState;
  @ApiProperty() canConfirm!: boolean;
  @ApiProperty() canMove!: boolean;
  @ApiProperty() canCancel!: boolean;
  @ApiProperty({ description: 'По плану лечения: перенести можно только на более поздний день' }) byPlan!: boolean;
  @ApiProperty() version!: number;
}
export class CabinetDayDto {
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty({ type: [CabinetSlotDto] }) slots!: CabinetSlotDto[];
}
