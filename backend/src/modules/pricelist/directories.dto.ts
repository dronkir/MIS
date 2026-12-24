import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsBoolean, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { Trim } from '../../common/text';

export class LeadSourceInputDto {
  @ApiProperty()
  @Trim()
  @IsString({ message: 'Укажите название.' })
  @MinLength(1, { message: 'Укажите название.' })
  @MaxLength(60, { message: 'Название: не больше 60 знаков.' })
  name!: string;
}

export class CancelReasonInputDto extends LeadSourceInputDto {
  @ApiProperty({ description: 'Показывать при отмене' })
  @IsBoolean()
  forCancel!: boolean;

  @ApiProperty({ description: 'Показывать при переносе' })
  @IsBoolean()
  forReschedule!: boolean;
}

export class ActiveDto {
  @ApiProperty()
  @IsBoolean()
  active!: boolean;
}

export class LeadSourceDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() active!: boolean;
}

export class CancelReasonDto extends LeadSourceDto {
  @ApiProperty() forCancel!: boolean;
  @ApiProperty() forReschedule!: boolean;
}

export class DiagnosisDto {
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
}

export class Icd10RowDto {
  @ApiProperty()
  @Trim()
  @Matches(/^[A-Z]\d{2}(\.\d)?$/, { message: 'Код МКБ-10: например K02.1.' })
  code!: string;

  @ApiProperty()
  @Trim()
  @IsString({ message: 'В файле МКБ-10 есть код без названия.' })
  @MinLength(1, { message: 'В файле МКБ-10 есть код без названия.' })
  @MaxLength(500)
  name!: string;

  @ApiPropertyOptional({ description: 'false — код отменён в НСИ' })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class Icd10ImportDto {
  @ApiProperty({ type: [Icd10RowDto] })
  @IsArray()
  @ArrayNotEmpty({ message: 'В файле нет стоматологических кодов МКБ-10.' })
  @ArrayMaxSize(1000, { message: 'Слишком много кодов: загружается только стоматологический раздел.' })
  @ValidateNested({ each: true })
  @Type(() => Icd10RowDto)
  rows!: Icd10RowDto[];
}

export class Icd10ResultDto {
  @ApiProperty({ description: 'Сколько диагнозов теперь можно выбрать' }) available!: number;
  @ApiProperty() added!: number;
  @ApiProperty() changed!: number;
}
