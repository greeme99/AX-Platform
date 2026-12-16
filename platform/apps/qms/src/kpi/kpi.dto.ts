import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from "class-validator";
import { EXPORT_REPORTS, GRANULARITIES } from "./kpi.policy";

export class KpiDashboardQueryDto {
  @IsOptional() @IsString() from?: string; // YYYY-MM-DD, 정책에서 검증
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsUUID() productId?: string; // 검사·부적합 구간에만 적용
  @IsOptional() @IsString() @MaxLength(64) workCenter?: string; // 검사·부적합 구간에만 적용
}

export class KpiTrendQueryDto extends KpiDashboardQueryDto {
  @IsOptional() @IsIn(GRANULARITIES) granularity?: string; // 기본 WEEK
}

export class KpiExportQueryDto extends KpiTrendQueryDto {
  @IsIn(EXPORT_REPORTS) report!: string; // DASHBOARD | TREND
  @IsOptional() @IsIn(["csv"]) format?: string; // csv만(DEC-057-3)
}
