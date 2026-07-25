// BOM 라인 DTO — OpenAPI BomLine. 수량·스크랩률은 Decimal 문자열.
import { IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator';

export class BomLineDto {
  @IsInt() @Min(1) sequence!: number;
  @IsUUID() componentItemId!: string;
  @Matches(/^\d+(\.\d+)?$/, { message: 'quantity는 Decimal 문자열이어야 합니다' }) quantity!: string;
  @IsOptional() @Matches(/^\d+(\.\d+)?$/) scrapRate?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
