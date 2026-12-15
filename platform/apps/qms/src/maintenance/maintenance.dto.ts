// 설비 보전 API 입력 검증(DEC-QMS-WEB-053).
import { Transform } from "class-transformer";
import { IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength } from "class-validator";
import { ASSET_NO, ASSET_STATUSES } from "./maintenance.policy";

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
