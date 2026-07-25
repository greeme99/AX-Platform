// 수주 생성 DTO (DRAFT). 라인은 MDM 품목을 참조한다.
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, ValidateNested } from 'class-validator';

export class SalesOrderLineDto {
  @IsInt() @Min(1) lineNo!: number;
  @IsUUID() itemId!: string;
  @Matches(/^\d+(\.\d+)?$/, { message: 'quantity는 Decimal 문자열이어야 합니다' }) quantity!: string;
  @IsString() @MaxLength(10) uom!: string;
  @IsOptional() @Matches(/^\d+(\.\d+)?$/) unitPrice?: string;
  @IsOptional() @IsString() requestedDeliveryAt?: string;
}

export class CreateSalesOrderDto {
  @IsUUID() customerId!: string;
  @IsOptional() @IsString() @MaxLength(50) customerPoNo?: string;
  @IsString() @MaxLength(10) companyCode!: string;
  @IsOptional() @IsString() @MaxLength(3) currency?: string;
  @IsOptional() @IsString() requestedDeliveryAt?: string;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => SalesOrderLineDto)
  lines!: SalesOrderLineDto[];
}
