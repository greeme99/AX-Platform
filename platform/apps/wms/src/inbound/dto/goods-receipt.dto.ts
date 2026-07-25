// Goods Receipt 생성 Line과 근거문서를 검증한다.
import { Type } from "class-transformer";
import { ArrayMinSize, IsArray, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateNested } from "class-validator";

export class GoodsReceiptLineDto {
  @IsUUID() lineId!: string;
  @IsUUID() itemId!: string;
  @IsString() @MaxLength(50) locationCode!: string;
  @Matches(/^[0-9]+(?:\.[0-9]+)?$/) quantity!: string;
  @IsString() @MaxLength(10) uom!: string;
  @IsOptional() @IsString() @MaxLength(80) lotNo?: string;
}

export class CreateGoodsReceiptDto {
  @IsString() @MaxLength(30) warehouseCode!: string;
  @IsIn(["PURCHASE_ORDER", "PRODUCTION_RECEIPT", "RETURN", "MANUAL"]) referenceType!: string;
  @IsString() @MaxLength(100) referenceNo!: string;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => GoodsReceiptLineDto)
  lines!: GoodsReceiptLineDto[];
}
