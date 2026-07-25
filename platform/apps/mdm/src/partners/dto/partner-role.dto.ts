// 거래처 역할 DTO — OpenAPI PartnerRoleDetail.
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { PARTNER_ROLES } from '../../common/enums';

export class PartnerRoleDto {
  @IsIn(PARTNER_ROLES) role!: string;
  @IsOptional() @IsString() @MaxLength(50) paymentTerm?: string;
  @IsOptional() @IsString() @MaxLength(3) currency?: string;
  @IsBoolean() isActive!: boolean;
}
