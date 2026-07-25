// BOM 버전 생성 DTO — OpenAPI BomCreate.
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsDateString, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { BomLineDto } from './bom-line.dto';

export class CreateBomDto {
  @IsString() @MaxLength(20) version!: string;
  @IsDateString() effectiveFrom!: string;
  @IsOptional() @IsDateString() effectiveTo?: string;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => BomLineDto)
  lines!: BomLineDto[];
}
