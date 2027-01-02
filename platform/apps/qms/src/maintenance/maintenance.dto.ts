// 설비 보전 API 입력 검증(DEC-QMS-WEB-053).
import { Transform, Type } from "class-transformer";
import { IsBoolean, IsIn, IsInt, IsISO8601, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from "class-validator";
import { ASSET_NO, ASSET_STATUSES, BREAKDOWN_STATUSES, INTERVAL_MAX_DAYS, ORDER_RESULTS, ORDER_STATUSES, PLAN_STATUSES } from "./maintenance.policy";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class CreateAssetDto {
  @Matches(ASSET_NO) assetNo!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(200) name!: string;
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(64) line?: string;
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(128) location?: string;
  @IsOptional() @IsUUID() gaugeEquipmentId?: string;
  @IsOptional() @IsString() installedOn?: string; // YYYY-MM-DD, 정책에서 검증
}
// null은 해당 항목을 비운다.
export class UpdateAssetDto {
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(200) name?: string;
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(64) line?: string | null;
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(128) location?: string | null;
  @IsOptional() @IsUUID() gaugeEquipmentId?: string | null;
  @IsOptional() @IsString() installedOn?: string | null;
}
export class AssetStatusDto {
  @IsIn(ASSET_STATUSES) status!: (typeof ASSET_STATUSES)[number];
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) reason?: string;
}
export class AssetQueryDto {
  @IsOptional() @IsIn(ASSET_STATUSES) status?: (typeof ASSET_STATUSES)[number];
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(64) line?: string;
}

export class CreatePlanDto {
  @IsUUID() assetId!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(200) title!: string;
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) instructions?: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(INTERVAL_MAX_DAYS) intervalDays!: number;
  @IsString() firstDueOn!: string; // YYYY-MM-DD, 정책에서 검증
}
export class PlanQueryDto {
  @IsOptional() @IsUUID() assetId?: string;
  @IsOptional() @IsIn(PLAN_STATUSES) status?: (typeof PLAN_STATUSES)[number];
}
export class OrderQueryDto {
  @IsOptional() @IsUUID() assetId?: string;
  @IsOptional() @IsIn(ORDER_STATUSES) status?: (typeof ORDER_STATUSES)[number];
  @IsOptional() @IsIn(["true", "false"]) overdue?: string;
}
export class CompleteOrderDto {
  @IsIn(ORDER_RESULTS) result!: (typeof ORDER_RESULTS)[number];
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) note?: string;
  @IsOptional() @IsString() doneOn?: string; // 생략 시 오늘, 정책에서 검증
}
export class CancelOrderDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string;
}

export class ReportBreakdownDto {
  @IsUUID() assetId!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) symptom!: string;
  @IsOptional() @IsISO8601() occurredAt?: string; // 생략 시 지금
  @IsBoolean() stopsAsset!: boolean;
  @IsOptional() @IsUUID() ncrId?: string;
  @IsOptional() @IsUUID() capaId?: string;
}
export class BreakdownQueryDto {
  @IsOptional() @IsUUID() assetId?: string;
  @IsOptional() @IsIn(BREAKDOWN_STATUSES) status?: (typeof BREAKDOWN_STATUSES)[number];
}
export class RepairedDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) cause!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) action!: string;
  @IsOptional() @IsUUID() ncrId?: string;
  @IsOptional() @IsUUID() capaId?: string;
}
export class VerifyBreakdownDto {
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) note?: string;
}

export class KpiQueryDto {
  @IsOptional() @IsUUID() assetId?: string;
  @IsOptional() @IsString() from?: string; // YYYY-MM-DD, 정책에서 검증
  @IsOptional() @IsString() to?: string;
}
