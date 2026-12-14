// 불량 카탈로그·일괄 NCR·첨부·분석 API의 신뢰 경계 입력을 검증한다.
import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateNested } from "class-validator";
import { ExternalReferenceDto } from "../quality/quality.dto";
import { CATALOG_KINDS, MAX_BULK_REFERENCES, PARETO_GROUPS, QUANTITY, TREND_BUCKETS } from "./defect.policy";

// UNCODED는 미분류 집계 키로 예약한다(보안 검토 L11).
const CODE = /^(?!UNCODED$)[A-Z0-9][A-Z0-9_-]{0,63}$/;
const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class CatalogQueryDto {
  @IsOptional() @IsIn(CATALOG_KINDS) kind?: string;
  @IsOptional() @IsIn(["true", "false"]) includeInactive?: string;
}
export class CreateCatalogItemDto {
  @IsIn(CATALOG_KINDS) kind!: string;
  @Matches(CODE) code!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(200) name!: string;
  @IsOptional() @IsString() @MaxLength(64) category?: string;
}
export class UpdateCatalogItemDto {
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(200) name?: string;
  @IsOptional() @IsString() @MaxLength(64) category?: string;
  @IsOptional() @IsBoolean() active?: boolean;
}

// 카탈로그 코드 필드. 단건 NCR(CreateNcrDto)과 일괄 NCR이 함께 쓴다.
export class DefectFieldsDto {
  @IsOptional() @IsArray() @ArrayMaxSize(10) @Matches(CODE, { each: true }) defectCodes?: string[];
  @IsOptional() @Matches(CODE) defectLocation?: string;
  @IsOptional() @Matches(QUANTITY) quantity?: string;
}
export class BulkNcrDto extends DefectFieldsDto {
  @IsIn(["INSPECTION", "CLAIM", "AUDIT", "SUPPLIER", "PROCESS", "TREND"]) sourceType!: string;
  @IsIn(["MINOR", "MAJOR", "CRITICAL"]) severity!: string;
  @IsString() @IsNotEmpty() @MaxLength(4000) description!: string;
  @IsOptional() @IsUUID() inspectionLotId?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_BULK_REFERENCES) @ValidateNested({ each: true }) @Type(() => ExternalReferenceDto) references!: ExternalReferenceDto[];
}
export class AttachmentDto { @IsOptional() @IsString() @MaxLength(1000) note?: string; }
export class AnalyticsQueryDto {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}/) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}/) to?: string;
  @IsOptional() @IsIn(PARETO_GROUPS) groupBy?: (typeof PARETO_GROUPS)[number];
  @IsOptional() @IsIn(TREND_BUCKETS) bucket?: (typeof TREND_BUCKETS)[number];
  @IsOptional() @IsIn(["INSPECTION", "CLAIM", "AUDIT", "SUPPLIER", "PROCESS", "TREND", "RELIABILITY"]) sourceType?: string;
}
