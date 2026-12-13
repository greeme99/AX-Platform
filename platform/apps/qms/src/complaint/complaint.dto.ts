// 고객 불만·8D 단계·다건 묶기·SCAR·협력사 평가표 API의 신뢰 경계 입력을 검증한다(P6).
import { Transform } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsDateString, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";
import { EIGHT_D } from "./complaint.policy";

const NO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CATALOG_CODE = /^(?!UNCODED$)[A-Z0-9][A-Z0-9_-]{0,63}$/;
const QUANTITY = /^\d{1,12}(\.\d{1,6})?$/;
const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export const COMPLAINT_STATUSES = ["OPEN", "IN_PROGRESS", "CLOSED"] as const;
export const SCAR_STATUSES = ["ISSUED", "RESPONDED", "CLOSED"] as const;

export class CreateComplaintDto {
  @Matches(NO) complaintNo!: string;
  @Matches(NO) customerCode!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(128) customerReference?: string;
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(128) lotNo?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @Matches(CATALOG_CODE, { each: true }) defectCodes?: string[];
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(4000) description!: string;
  @IsOptional() @Matches(QUANTITY) quantity?: string;
  @IsIn(["MINOR", "MAJOR", "CRITICAL"]) severity!: string;
  @IsDateString() receivedAt!: string;
  @IsOptional() @IsUUID() nonconformanceId?: string;
}
export class ComplaintQueryDto {
  @IsOptional() @IsIn(COMPLAINT_STATUSES) status?: string;
  @IsOptional() @Matches(NO) customerCode?: string;
  @IsOptional() @IsIn(["true"]) overdue?: string;
}
export class CompleteStageDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(4000) summary!: string;
}
export const STAGE_PARAM = EIGHT_D;
export class GroupComplaintsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ArrayUnique() @IsUUID("all", { each: true }) complaintIds!: string[];
}

export class CreateScarDto {
  @Matches(NO) scarNo!: string;
  @Matches(NO) supplierCode!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) title!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(4000) description!: string;
  @IsOptional() @IsUUID() nonconformanceId?: string;
  @IsOptional() @IsUUID() complaintId?: string;
  @IsDateString() dueAt!: string;
}
export class ScarQueryDto {
  @IsOptional() @IsIn(SCAR_STATUSES) status?: string;
  @IsOptional() @Matches(NO) supplierCode?: string;
}
export class ScarResponseDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(4000) containment!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(4000) rootCause!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(4000) correctiveAction!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(4000) preventiveAction?: string;
}
export class ScarReviewDto {
  @IsIn(["ACCEPTED", "REJECTED"]) result!: "ACCEPTED" | "REJECTED";
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) comment?: string;
}
export class ScorecardQueryDto {
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
}
