// APQP·PPAP API 입력 검증(DEC-QMS-WEB-046). 산출물 목록·단계·상태·요구 수준은 서버가 정한다.
import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from "class-validator";
import { DELIVERABLE_KEYS } from "./apqp.policy";

const NO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class CreateApqpProjectDto {
  @Matches(NO) projectNo!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) title!: string;
  @IsUUID() productId!: string;
}
export class ApqpQueryDto {
  @IsOptional() @IsIn(["ACTIVE", "COMPLETED", "CANCELLED"]) status?: string;
  @IsOptional() @IsUUID() productId?: string;
}
// 산출물 증빙 설정. refType null이면 비운다.
export class SetDeliverableDto {
  @IsIn(DELIVERABLE_KEYS) key!: string;
  @IsOptional() @IsIn(["DOCUMENT", "URL"]) refType?: "DOCUMENT" | "URL" | null;
  @IsOptional() @IsUUID() refId?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) refUri?: string;
}
export class ReasonDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string;
}

export class CreatePpapDto {
  @Matches(NO) ppapNo!: string;
  @IsUUID() productId!: string;
  @IsOptional() @IsUUID() apqpProjectId?: string;
  @Matches(NO) customerCode!: string;
  @IsInt() @Min(1) @Max(5) level!: number;
}
export class PpapElementDto {
  @IsInt() @Min(1) @Max(18) no!: number;
  @IsOptional() @IsBoolean() notApplicable?: boolean;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) note?: string;
  @IsOptional() @IsIn(["SYSTEM", "DOCUMENT", "URL"]) refType?: "SYSTEM" | "DOCUMENT" | "URL" | null;
  @IsOptional() @IsUUID() refId?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) refUri?: string;
}
export class UpdatePpapDto {
  @IsOptional() @IsInt() @Min(1) @Max(5) level?: number;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(18) @ValidateNested({ each: true }) @Type(() => PpapElementDto) elements?: PpapElementDto[];
}
// 고객 제출 기록(수동): 고객 문서 번호는 선택.
export class SubmitPpapDto {
  @IsOptional() @Transform(trim) @IsString() @MaxLength(128) customerDocumentNo?: string;
}
// 고객 결정 기록(수동). 반려는 메모(사유) 필수.
export class PpapDecisionDto {
  @IsIn(["APPROVED", "REJECTED"]) decision!: "APPROVED" | "REJECTED";
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) customerNote?: string;
}
export class PpapQueryDto {
  @IsOptional() @IsIn(["DRAFT", "SUBMITTED", "APPROVED", "REJECTED"]) status?: string;
  @IsOptional() @IsUUID() productId?: string;
}
