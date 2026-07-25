// 품목 수정 DTO — OpenAPI ItemUpdate. 부분 수정, status 전이 포함.
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { MASTER_STATUS } from '../../common/enums';

export class UpdateItemDto {
  @IsOptional() @IsString() @MaxLength(200) itemName?: string;
  @IsOptional() @IsString() @MaxLength(200) itemNameEn?: string;
  @IsOptional() @IsString() @MaxLength(50) itemGroup?: string;
  @IsOptional() @IsString() @MaxLength(500) spec?: string;
  @IsOptional() @IsString() @MaxLength(100) drawingNo?: string;
  @IsOptional() @IsIn(MASTER_STATUS) status?: string;
  @IsOptional() @IsString() @MaxLength(10) plantCode?: string;
}
