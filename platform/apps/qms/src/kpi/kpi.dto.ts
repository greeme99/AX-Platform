import { IsOptional, IsString, IsUUID, MaxLength } from "class-validator";

export class KpiDashboardQueryDto {
  @IsOptional() @IsString() from?: string; // YYYY-MM-DD, 정책에서 검증
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsUUID() productId?: string; // 검사·부적합 구간에만 적용
  @IsOptional() @IsString() @MaxLength(64) workCenter?: string; // 검사·부적합 구간에만 적용
}
