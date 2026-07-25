// 재고실사와 Supervisor 재고조정 입력을 검증한다.
import { Type } from "class-transformer";
import { ArrayMinSize, IsArray, IsISO8601, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested } from "class-validator";

export class CycleCountLineDto {
  @IsUUID() itemId!: string;
  @IsOptional() @IsString() @MaxLength(80) lotNo?: string;
  @Matches(/^[0-9]+(?:\.[0-9]+)?$/) countedQty!: string;
  @IsString() @MaxLength(10) uom!: string;
}

export class CreateCycleCountDto {
  @IsString() @MaxLength(30) warehouseCode!: string;
  @IsString() @MaxLength(50) locationCode!: string;
  @IsISO8601() countedAt!: string;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => CycleCountLineDto)
  lines!: CycleCountLineDto[];
}

export class CreateStockAdjustmentDto {
  @IsString() @MaxLength(30) warehouseCode!: string;
  @IsString() @MaxLength(50) locationCode!: string;
  @IsUUID() itemId!: string;
  @IsOptional() @IsString() @MaxLength(80) lotNo?: string;
  @Matches(/^-?[0-9]+(?:\.[0-9]+)?$/) delta!: string;
  @IsString() @MaxLength(10) uom!: string;
  @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}
