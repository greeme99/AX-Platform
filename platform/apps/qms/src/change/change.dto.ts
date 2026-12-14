// 4M 변경관리 API 입력 검증(DEC-QMS-WEB-044). 영향 목록·상태·시행/종결 시각은 서버가 정한다.
import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from "class-validator";
import { CATEGORIES, ITEM_TYPES, ORIGINS, STATUSES } from "./change.policy";

const NO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const KEY = new RegExp(`^(${ITEM_TYPES.join("|")}):[0-9a-f-]{36}$`);
const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class CreateChangeRequestDto {
  @Matches(NO) changeNo!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) title!: string;
  @IsIn(CATEGORIES) category!: (typeof CATEGORIES)[number];
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(4000) description!: string;
  @IsUUID() productId!: string;
  @IsIn(ORIGINS) origin!: (typeof ORIGINS)[number];
  @IsOptional() @Matches(CODE) supplierCode?: string;
  @IsOptional() @IsUUID() plmChangeId?: string;
  @IsOptional() @IsBoolean() customerApprovalRequired?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(100) tightenedLots?: number;
}
export class ImpactVerdictDto {
  @Matches(KEY) key!: string;
  @IsIn(["REVISION_REQUIRED", "NO_IMPACT"]) verdict!: "REVISION_REQUIRED" | "NO_IMPACT";
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) note?: string;
}
export class UpdateChangeRequestDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => ImpactVerdictDto) impacts!: ImpactVerdictDto[];
}
export class RejectChangeRequestDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string;
}
export class ImplementChangeRequestDto {
  // 고객 승인 필요 변경이면 필수: 고객 승인서 번호·PPAP 승인 등 증빙 참조.
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) customerApprovalReference?: string;
}
export class LinkRevisionDto {
  @Matches(KEY) key!: string;
  @IsUUID() newItemId!: string;
}
export class CloseChangeRequestDto {
  @IsIn(["FAI", "LOT"]) verificationType!: "FAI" | "LOT";
  @IsUUID() verificationId!: string;
}
export class ChangeRequestQueryDto {
  @IsOptional() @IsIn(STATUSES) status?: string;
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @Matches(CODE) supplierCode?: string;
}
const PLM_STATUSES = ["DRAFT", "SUBMITTED", "IMPACT_ANALYSIS", "APPROVED", "CONVERTED", "REJECTED", "IN_IMPLEMENTATION", "COMPLETED", "CANCELLED"] as const;
export class PlmChangeQueryDto {
  @IsOptional() @IsIn(PLM_STATUSES) status?: string;
}
