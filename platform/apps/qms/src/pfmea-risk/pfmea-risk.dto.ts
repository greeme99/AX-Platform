// PFMEA 위험 API 입력 검증(DEC-QMS-WEB-054).
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";
import { RPN_MAX_THRESHOLD } from "./pfmea-risk.policy";

export class RiskQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(RPN_MAX_THRESHOLD) threshold?: number;
}
