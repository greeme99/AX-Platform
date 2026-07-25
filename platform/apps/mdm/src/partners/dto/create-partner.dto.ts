// 거래처 생성 DTO — OpenAPI PartnerCreate. partnerCode 미지정 시 채번, biz_reg_no 중복 검출(Q1).
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { PartnerRoleDto } from './partner-role.dto';

export class CreatePartnerDto {
  @IsOptional() @IsString() @MaxLength(50) partnerCode?: string;
  @IsString() @MaxLength(200) partnerName!: string;
  @IsOptional() @IsString() @MaxLength(20) bizRegNo?: string;
  @IsOptional() @IsString() @MaxLength(2) countryCode?: string;
  @IsOptional() @IsString() @MaxLength(200) contact?: string;
  @IsString() @MaxLength(10) companyCode!: string;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => PartnerRoleDto)
  roles!: PartnerRoleDto[];
}
