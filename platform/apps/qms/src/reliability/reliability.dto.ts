// P12 신뢰성 시험 계획·실행 입력 DTO를 검증한다.
import { IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from "class-validator";

export class CreateReliabilityPlanDto {
  @IsString() @MaxLength(64) planNo!: string;
  @IsUUID() productId!: string;
  @IsIn(["ORT", "ENVIRONMENTAL", "LIFE", "BURN_IN"]) testType!: string;
  @IsString() @MaxLength(300) title!: string;
  @IsInt() @Min(1) @Max(3650) intervalDays!: number;
  @IsInt() @Min(1) @Max(10000) sampleSize!: number;
  @IsString() @MaxLength(500) acceptanceCriteria!: string;
  @IsISO8601() nextDueAt!: string;
}

export class RecordReliabilityRunDto {
  @IsString() @MaxLength(64) runNo!: string;
  @IsInt() @Min(1) @Max(10000) sampleTested!: number;
  @IsInt() @Min(0) @Max(10000) failedCount!: number;
  @IsOptional() @IsString() @MaxLength(120) failureMode?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  @IsISO8601() testedAt!: string;
}
