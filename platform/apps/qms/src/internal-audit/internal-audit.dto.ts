// 내부감사 API 입력 검증(DEC-QMS-WEB-052).
import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from "class-validator";
import { AUDIT_NO, AUDIT_STATUSES, AUDITORS_MAX } from "./internal-audit.policy";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class AuditorDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(100) actorId!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(64) department!: string;
}
export class CreateInternalAuditPlanDto {
  @Matches(AUDIT_NO) auditNo!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) title!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) scope!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(64) auditeeDepartment!: string;
  @IsString() plannedDate!: string; // YYYY-MM-DD, 정책에서 검증
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(100) leadAuditorId!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(AUDITORS_MAX) @ValidateNested({ each: true }) @Type(() => AuditorDto) auditors!: AuditorDto[];
}
export class ReplaceAuditorsDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(100) leadAuditorId!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(AUDITORS_MAX) @ValidateNested({ each: true }) @Type(() => AuditorDto) auditors!: AuditorDto[];
}
export class InternalAuditPlanQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(2000) @Max(2200) year?: number;
  @IsOptional() @IsIn(AUDIT_STATUSES) status?: (typeof AUDIT_STATUSES)[number];
}
