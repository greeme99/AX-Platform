// 추적 연결 API의 신뢰 경계 입력을 검증한다.
import { Type } from "class-transformer";
import { IsIn, IsInt, IsNotEmpty, IsNumberString, IsObject, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from "class-validator";

export class TraceRefDto {
  @IsString() @IsNotEmpty() @MaxLength(32) sourceSystem!: string;
  @IsString() @IsNotEmpty() @MaxLength(64) referenceType!: string;
  @IsString() @IsNotEmpty() @MaxLength(128) referenceId!: string;
}
export class CreateTraceLinkDto {
  @IsObject() @ValidateNested() @Type(() => TraceRefDto) parent!: TraceRefDto;
  @IsObject() @ValidateNested() @Type(() => TraceRefDto) child!: TraceRefDto;
  @IsOptional() @IsNumberString() quantity?: string;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
export class VoidTraceLinkDto { @IsString() @IsNotEmpty() @MaxLength(1000) reason!: string; }
export class TraceQueryDto extends TraceRefDto {
  @IsOptional() @IsIn(["backward", "forward"]) direction?: "backward" | "forward";
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) depth?: number;
}
