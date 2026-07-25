// Picking과 Goods Issue Line 수량을 검증한다.
import { Type } from "class-transformer";
import { ArrayMinSize, IsArray, IsOptional, IsString, IsUUID, Matches, ValidateNested } from "class-validator";

export class PickLineDto {
  @IsUUID() outboundLineId!: string;
  @IsString() locationCode!: string;
  @IsOptional() @IsString() lotNo?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) serialNos?: string[];
  @Matches(/^[0-9]+(?:\.[0-9]+)?$/) quantity!: string;
}
export class ConfirmPickDto {
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => PickLineDto) lines!: PickLineDto[];
}
export class GoodsIssueLineDto {
  @IsUUID() outboundLineId!: string;
  @Matches(/^[0-9]+(?:\.[0-9]+)?$/) quantity!: string;
}
export class ConfirmGoodsIssueDto {
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => GoodsIssueLineDto) lines!: GoodsIssueLineDto[];
}
