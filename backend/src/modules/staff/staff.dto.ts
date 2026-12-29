import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayNotEmpty, ArrayUnique, IsArray, IsEmail, IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { Trim } from '../../common/text';
import { type RoleCode, ROLES } from '../auth/permissions';

/** Бухгалтер и руководитель — только роли входа, в штате это «другая должность». */
export const POSITIONS = ['admin', 'operator', 'doctor', 'assistant', 'manager', 'other'] as const;
export type Position = (typeof POSITIONS)[number];

const NAME_MAX = { message: 'Фамилия, имя и отчество: не больше 100 знаков каждое.' };

export class EmployeeInputDto {
  @ApiProperty()
  @Trim()
  @IsString({ message: 'Укажите фамилию и имя.' })
  @MinLength(1, { message: 'Укажите фамилию и имя.' })
  @MaxLength(100, NAME_MAX)
  lastName!: string;

  @ApiProperty()
  @Trim()
  @IsString({ message: 'Укажите фамилию и имя.' })
  @MinLength(1, { message: 'Укажите фамилию и имя.' })
  @MaxLength(100, NAME_MAX)
  firstName!: string;

  @ApiPropertyOptional()
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(100, NAME_MAX)
  middleName?: string;

  @ApiProperty({ enum: POSITIONS, enumName: 'Position' })
  @IsIn(POSITIONS, { message: 'Выберите должность.' })
  position!: Position;

  @ApiPropertyOptional({ description: 'Название должности, обязательно при position = other' })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'Название должности: не больше 100 знаков.' })
  jobTitle?: string;

  @ApiProperty({ description: 'Российский номер в любом виде, хранится и отдаётся как +79001234567' })
  @IsString({ message: 'Укажите телефон.' })
  @MinLength(1, { message: 'Укажите телефон.' })
  phone!: string;

  @ApiPropertyOptional()
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsEmail({}, { message: 'Проверьте адрес почты.' })
  email?: string;

  @ApiPropertyOptional({ description: 'Название из справочника специализаций, обязательно у врача' })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  specialty?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt({ message: 'Проверьте год начала практики.' })
  practiceSince?: number;

  @ApiPropertyOptional({ maxLength: 300 })
  @Trim({ emptyAsUndefined: true })
  @IsOptional()
  @IsString()
  @MaxLength(300, { message: 'Описание врача: не больше 300 знаков.' })
  bio?: string;
}

export class AccessInputDto {
  @ApiProperty({ description: 'Без учёта регистра, хранится строчными' })
  @Trim()
  @Matches(/^[a-z0-9][a-z0-9._-]{2,31}$/i, { message: 'Логин: от 3 до 32 знаков, латинские буквы, цифры, точка, дефис.' })
  login!: string;

  @ApiProperty({ enum: ROLES, isArray: true, enumName: 'RoleCode' })
  @IsArray({ message: 'Выберите хотя бы одну роль.' })
  @ArrayNotEmpty({ message: 'Выберите хотя бы одну роль.' })
  @ArrayUnique({ message: 'Роль указана дважды.' })
  @IsIn(ROLES, { each: true, message: 'Неизвестная роль.' })
  roles!: RoleCode[];
}

export class CreateEmployeeDto extends EmployeeInputDto {
  @ApiPropertyOptional({ type: AccessInputDto, description: 'Сразу выдать вход. Ошибка в нём отменяет и создание сотрудника' })
  @IsOptional()
  @ValidateNested()
  @Type(() => AccessInputDto)
  access?: AccessInputDto;
}

export class CreateUserDto extends AccessInputDto {
  @ApiProperty()
  @Matches(/^[0-9a-f-]{36}$/i, { message: 'Сотрудник не найден.' })
  employeeId!: string;
}

export class ReasonDto {
  @ApiProperty()
  @Trim()
  @IsString({ message: 'Укажите причину.' })
  @MinLength(1, { message: 'Укажите причину.' })
  @MaxLength(300, { message: 'Причина: не больше 300 знаков.' })
  reason!: string;
}

export class EmployeeDto {
  @ApiProperty() id!: string;
  @ApiProperty() lastName!: string;
  @ApiProperty() firstName!: string;
  @ApiProperty() middleName!: string;
  @ApiProperty({ enum: POSITIONS, enumName: 'Position' }) position!: Position;
  @ApiPropertyOptional() jobTitle?: string;
  @ApiProperty() phone!: string;
  @ApiPropertyOptional() email?: string;
  @ApiPropertyOptional() specialty?: string;
  @ApiPropertyOptional() practiceSince?: number;
  @ApiPropertyOptional() bio?: string;
  @ApiPropertyOptional({ description: 'Дата увольнения, YYYY-MM-DD' }) dismissedAt?: string;
  @ApiPropertyOptional() dismissReason?: string;
}

export class UserDto {
  @ApiProperty() id!: string;
  @ApiProperty() employeeId!: string;
  @ApiProperty() login!: string;
  @ApiProperty({ enum: ROLES, isArray: true, enumName: 'RoleCode' }) roles!: RoleCode[];
  @ApiProperty() blocked!: boolean;
  @ApiPropertyOptional() blockReason?: string;
  @ApiProperty() mustChangePassword!: boolean;
  @ApiPropertyOptional({ format: 'date-time' }) lastLoginAt?: string;
}

export class StaffEventDto {
  @ApiProperty() id!: string;
  @ApiProperty() employeeId!: string;
  @ApiProperty({ format: 'date-time' }) at!: string;
  @ApiProperty() who!: string;
  @ApiProperty() text!: string;
}

export class IssuedPasswordDto {
  @ApiProperty() login!: string;
  @ApiProperty({ description: 'Временный пароль. Отдаётся один раз, в БД только хэш' }) password!: string;
}

export class CreatedEmployeeDto {
  @ApiProperty() id!: string;
  @ApiPropertyOptional({ type: IssuedPasswordDto }) issued?: IssuedPasswordDto;
}

export class DoctorDto {
  @ApiProperty() id!: string;
  @ApiProperty() fullName!: string;
  @ApiProperty() shortName!: string;
  @ApiProperty() specialty!: string;
  @ApiPropertyOptional() practiceSince?: number;
  @ApiPropertyOptional() bio?: string;
  @ApiProperty({ description: 'Уволен: в истории имя остаётся, записать к нему нельзя' }) dismissed!: boolean;
}
