// 신뢰성 시험 API의 신뢰 경계 입력을 검증한다(P12, DEC-QMS-WEB-038). verdict·totalFailures·ncrId는 입력받지 않고 서버가 정한다.
import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from "class-validator";
import { PLAN_STATUSES, TEST_TYPES } from "./reliability.policy";

const NO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const REV = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const ITEM = /^T\d{2,3}$/;
const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class ReliabilityItemDto {
  @Matches(ITEM) itemNo!: string;
  @IsIn(TEST_TYPES) testType!: (typeof TEST_TYPES)[number];
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(200) name!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(1000) condition!: string;
  @IsInt() @Min(1) @Max(3650) intervalDays!: number;
  @IsInt() @Min(1) @Max(100000) sampleSize!: number;
  @IsInt() @Min(0) @Max(100000) allowedFailures!: number;
}
export class CreateReliabilityPlanDto {
  @Matches(NO) planNo!: string;
  @Matches(REV) revision!: string;
  @IsUUID() productId!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => ReliabilityItemDto) items!: ReliabilityItemDto[];
}
export class UpdateReliabilityPlanDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => ReliabilityItemDto) items!: ReliabilityItemDto[];
}
export class RejectReliabilityPlanDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string;
}
export class ReliabilityPlanQueryDto {
  @IsOptional() @IsIn(PLAN_STATUSES) status?: string;
  @IsOptional() @IsUUID() productId?: string;
}
export class FailureDto {
  @IsString() @IsNotEmpty() @MaxLength(64) defectCode!: string;
  @IsInt() @Min(1) @Max(100000) count!: number;
}
export class CreateReliabilityResultDto {
  @Matches(ITEM) itemNo!: string;
  // 생략하면 서버 현재 시각. 미래 시각은 422.
  @IsOptional() @IsDateString() testedAt?: string;
  @IsInt() @Min(1) @Max(100000) sampleSize!: number;
  @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => FailureDto) failures!: FailureDto[];
}
export class ReliabilityDueQueryDto {
  @IsOptional() @IsUUID() productId?: string;
}
export class FailureParetoQueryDto {
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
}

// DEC-QMS-WEB-055-1. 현장 고장 기록 입력. 참조(NCR·불만·불량 코드)는 서비스가 존재·활성 여부를 검증한다.
const SERIAL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export class CreateFieldFailureDto {
  @IsUUID() productId!: string;
  @Matches(SERIAL) serialNo!: string;
  @IsDateString() failedAt!: string;
  @IsInt() @Min(0) @Max(10_000_000) operatingHours!: number;
  @IsOptional() @IsInt() @Min(0) @Max(525_600) repairMinutes?: number;
  @IsOptional() @Matches(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/) defectCode?: string;
  @IsOptional() @IsUUID() ncrId?: string;
  @IsOptional() @IsUUID() complaintId?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) note?: string;
}
export class FieldFailureQueryDto {
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @Matches(SERIAL) serialNo?: string;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
}

export class FieldStatsQueryDto {
  @IsUUID() productId!: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000_000) totalOperatingHours!: number;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
}

export class WeibullQueryDto {
  @IsUUID() productId!: string;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
}
