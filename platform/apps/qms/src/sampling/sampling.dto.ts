// ISO 2859-1 샘플링 설정·계획 미리보기·전환·검사 주기 API의 신뢰 경계 입력을 검증한다.
import { Type } from "class-transformer";
import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min } from "class-validator";
import { AQLS, LEVELS, SEVERITIES } from "./sampling.policy";

const CODE = /^[^\s].{0,63}$/;

// 검사기준(InspectionSpecification.sampling)에 붙는 설정. everyMinutes·everyUnits는 순회·공정 검사 주기(선택).
export class SamplingConfigDto {
  @IsIn(["ISO2859_1"]) scheme!: "ISO2859_1";
  @IsIn(LEVELS) level!: (typeof LEVELS)[number];
  @IsIn(AQLS) aql!: (typeof AQLS)[number];
  @IsOptional() @IsInt() @Min(1) @Max(10_080) everyMinutes?: number;
  @IsOptional() @IsInt() @Min(1) @Max(10_000_000) everyUnits?: number;
}
export class PlanQueryDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(100_000_000) lotSize!: number;
  @IsIn(LEVELS) level!: (typeof LEVELS)[number];
  @IsIn(AQLS) aql!: (typeof AQLS)[number];
  @IsOptional() @IsIn(["NORMAL", "TIGHTENED", "REDUCED"]) severity?: "NORMAL" | "TIGHTENED" | "REDUCED";
}
export class StateQueryDto { @IsOptional() @Matches(CODE) specificationCode?: string; }
export class ScheduleQueryDto {
  @Matches(CODE) specificationCode!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100_000_000) producedSinceLast?: number;
}
export class TransitionDto {
  @IsIn(SEVERITIES) to!: (typeof SEVERITIES)[number];
  @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string;
}
