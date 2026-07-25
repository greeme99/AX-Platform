// EBOM Header·Line 작성과 검토·Release 입력을 검증한다.
import { Type } from "class-transformer";
import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";

export class StructureLineDto {
  @IsInt() @Min(1) sequence!: number;
  @IsUUID() componentProductId!: string;
  @IsOptional() @IsUUID() componentRevisionId?: string;
  @Matches(/^(?=\d{1,9}(?:\.\d{1,6})?$)(?!0+(?:\.0+)?$)\d+(?:\.\d+)?$/) quantity!: string;
  @IsOptional() @Matches(/^(?:0(?:\.\d{1,4})?|1(?:\.0{1,4})?)$/) scrapRate = "0";
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class CreateStructureDto {
  @IsString() @MinLength(1) @MaxLength(20) structureVersion!: string;
  @IsDateString({ strict: true }) effectiveFrom!: string;
  @IsOptional() @IsDateString({ strict: true }) effectiveTo?: string;
  @IsOptional() @IsUUID() legacyMdmBomId?: string;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => StructureLineDto) lines!: StructureLineDto[];
}

export class UpdateStructureDto {
  @IsOptional() @IsDateString({ strict: true }) effectiveFrom?: string;
  @IsOptional() @IsDateString({ strict: true }) effectiveTo?: string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => StructureLineDto) lines?: StructureLineDto[];
}

export class ReviewStructureDto {
  @IsString() @MinLength(1) @MaxLength(2000) comment!: string;
}

export class ReleaseStructureDto {
  @IsString() @MinLength(1) @MaxLength(2000) comment!: string;
}
