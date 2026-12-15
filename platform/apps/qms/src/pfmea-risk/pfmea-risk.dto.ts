// PFMEA 위험 API 입력 검증(DEC-QMS-WEB-054).
import { Type } from "class-transformer";
import { Transform } from "class-transformer";
import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUrl, IsUUID, Matches, Max, MaxLength, Min } from "class-validator";
import { ACTION_STATUSES, FEEDBACK_MAX_DAYS, RPN_MAX_THRESHOLD } from "./pfmea-risk.policy";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class RiskQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(RPN_MAX_THRESHOLD) threshold?: number;
}

export class CreatePfmeaActionDto {
  @Matches(/^R\d{2,3}$/) rowId!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(1000) description!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(100) ownerId!: string;
  @IsString() dueDate!: string; // YYYY-MM-DD, 정책에서 검증
}
export class ActionQueryDto {
  @IsOptional() @IsIn(ACTION_STATUSES) status?: (typeof ACTION_STATUSES)[number];
  @IsOptional() @Matches(/^R\d{2,3}$/) rowId?: string;
}
export class CompletePfmeaActionDto {
  @IsUrl() @MaxLength(1000) evidenceUri!: string;
  @IsInt() @Min(1) @Max(10) severity!: number;
  @IsInt() @Min(1) @Max(10) occurrence!: number;
  @IsInt() @Min(1) @Max(10) detection!: number;
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) note?: string;
}
export class CancelPfmeaActionDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string;
}

export class CreateRowLinkDto {
  @Matches(/^R\d{2,3}$/) rowId!: string;
  @IsOptional() @Matches(/^[A-Z0-9][A-Z0-9_-]{0,63}$/) defectCode?: string;
  @IsOptional() @IsUUID() ncrId?: string;
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(1000) note?: string;
}
export class LinkQueryDto {
  @IsOptional() @Matches(/^R\d{2,3}$/) rowId?: string;
}
export class FeedbackQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(FEEDBACK_MAX_DAYS) days?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) minCount?: number;
}
