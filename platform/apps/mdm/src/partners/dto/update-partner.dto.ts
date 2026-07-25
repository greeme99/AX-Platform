// 거래처 수정 DTO — OpenAPI PartnerUpdate. 부분 수정, roles 지정 시 전체 교체.
import { Type } from 'class-transformer';
import { IsArray, IsIn, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { MASTER_STATUS } from '../../common/enums';
import { PartnerRoleDto } from './partner-role.dto';

export class UpdatePartnerDto {
  @IsOptional() @IsString() @MaxLength(200) partnerName?: string;
  @IsOptional() @IsString() @MaxLength(20) bizRegNo?: string;
  @IsOptional() @IsString() @MaxLength(2) countryCode?: string;
  @IsOptional() @IsString() @MaxLength(200) contact?: string;
  @IsOptional() @IsIn(MASTER_STATUS) status?: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => PartnerRoleDto)
  roles?: PartnerRoleDto[];
}
