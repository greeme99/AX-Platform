// 품목 생성 DTO — OpenAPI ItemCreate. itemCode 미지정 시 채번한다.
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { ITEM_TYPES } from '../../common/enums';

export class CreateItemDto {
  @IsOptional() @IsString() @MaxLength(50) itemCode?: string;
  @IsString() @MaxLength(200) itemName!: string;
  @IsOptional() @IsString() @MaxLength(200) itemNameEn?: string;
  @IsIn(ITEM_TYPES) itemType!: string;
  @IsOptional() @IsString() @MaxLength(50) itemGroup?: string;
  @IsString() @MaxLength(10) baseUom!: string;
  @IsOptional() @IsString() @MaxLength(500) spec?: string;
  @IsOptional() @IsString() @MaxLength(100) drawingNo?: string;
  @IsString() @MaxLength(10) companyCode!: string;
  @IsOptional() @IsString() @MaxLength(10) plantCode?: string;
}
