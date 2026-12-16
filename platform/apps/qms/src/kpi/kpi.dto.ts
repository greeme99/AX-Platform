import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from "class-validator";
import { EXPORT_REPORTS, GRANULARITIES, KPI_MAX_DAYS, REPORT_SCHEDULES } from "./kpi.policy";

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

export class CreateKpiReportDto {
  @IsString() @MinLength(1) @MaxLength(120) name!: string;
  @IsIn(EXPORT_REPORTS) report!: string;
  @IsOptional() @IsIn(GRANULARITIES) granularity?: string; // TREND만 의미, 기본 WEEK
  @IsInt() @Min(1) @Max(KPI_MAX_DAYS) windowDays!: number; // 어제까지 최근 N일
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @IsString() @MaxLength(64) workCenter?: string;
  @IsIn(REPORT_SCHEDULES) schedule!: string; // NONE | DAILY | WEEKLY
}
