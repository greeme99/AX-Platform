// Warehouse·Location 생성과 재고·Snapshot 조회 입력을 검증한다.
import { Transform } from "class-transformer";
import { IsBoolean, IsIn, IsISO8601, IsOptional, IsString, IsUUID, MaxLength } from "class-validator";

export class CreateWarehouseDto {
  @IsString() @MaxLength(30) warehouseCode!: string;
  @IsString() @MaxLength(120) warehouseName!: string;
  @IsString() @MaxLength(10) companyCode!: string;
}

export class CreateLocationDto {
  @IsString() @MaxLength(30) warehouseCode!: string;
  @IsString() @MaxLength(50) locationCode!: string;
  @IsIn(["RECEIVING", "STORAGE", "STAGING", "SHIPPING", "QUARANTINE"])
  locationType!: string;
}

export class ListLocationsQuery {
  @IsOptional() @IsString() warehouseCode?: string;
  @IsOptional() @IsIn(["AVAILABLE", "HOLD", "BLOCKED"]) status?: string;
}

export class ListStockQuery {
  @IsOptional() @IsString() warehouseCode?: string;
  @IsOptional() @IsString() locationCode?: string;
  @IsOptional() @IsUUID() itemId?: string;
  @IsOptional() @IsString() lotNo?: string;
  @IsOptional() @Transform(({ value }) => value === "true" ? true : value === "false" ? false : value) @IsBoolean()
  availableOnly?: boolean;
}

export class StockSnapshotQuery {
  @IsOptional() @IsString() warehouseCode?: string;
  @IsOptional() @IsUUID() itemId?: string;
  @IsOptional() @IsISO8601() asOf?: string;
}
