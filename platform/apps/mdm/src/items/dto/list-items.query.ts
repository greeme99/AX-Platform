// 품목 목록 조회 쿼리 — OpenAPI listItems 파라미터.
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { ITEM_TYPES, MASTER_STATUS } from '../../common/enums';

export class ListItemsQuery {
  @IsOptional() @IsIn(ITEM_TYPES) itemType?: string;
  @IsOptional() @IsIn(MASTER_STATUS) status?: string;
  @IsOptional() @IsString() q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) size: number = 50;
}
