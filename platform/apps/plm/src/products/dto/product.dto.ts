// Product 생성·수정·목록 입력을 승인된 OpenAPI 범위로 검증한다.
import { Type } from "class-transformer";
import { IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from "class-validator";
import { ProductStatus, ProductType } from "../../../node_modules/.prisma-plm/client";

export class CreateProductDto {
  @IsString() @MinLength(1) @MaxLength(50) productCode!: string;
  @IsString() @MinLength(1) @MaxLength(200) productName!: string;
  @IsOptional() @IsString() @MaxLength(200) productNameEn?: string;
  @IsEnum(ProductType) productType!: ProductType;
  @IsOptional() @IsString() @MaxLength(50) productGroup?: string;
  @IsString() @MinLength(1) @MaxLength(10) baseUom!: string;
  @IsOptional() @IsString() @MaxLength(10) plantCode?: string;
  @IsOptional() @IsUUID() legacyMdmItemId?: string;
}

export class UpdateProductDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) productName?: string;
  @IsOptional() @IsString() @MaxLength(200) productNameEn?: string;
  @IsOptional() @IsString() @MaxLength(50) productGroup?: string;
  @IsOptional() @IsEnum(ProductStatus) status?: ProductStatus;
}

export class ListProductsQuery {
  @IsOptional() @IsEnum(ProductStatus) status?: ProductStatus;
  @IsOptional() @IsEnum(ProductType) productType?: ProductType;
  @IsOptional() @IsString() @MaxLength(50) productGroup?: string;
  @IsOptional() @IsString() @MaxLength(200) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) size = 50;
}
