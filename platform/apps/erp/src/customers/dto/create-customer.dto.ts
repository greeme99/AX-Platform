// 고객 생성 DTO. customerCode 미지정 시 채번.
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class CreateCustomerDto {
  @IsOptional() @IsString() @MaxLength(50) customerCode?: string;
  @IsString() @MaxLength(200) customerName!: string;
  @IsOptional() @IsUUID() mdmPartnerId?: string;
  @IsOptional() @IsString() @MaxLength(2) countryCode?: string;
  @IsOptional() @IsString() @MaxLength(3) currency?: string;
  @IsOptional() @IsString() @MaxLength(50) paymentTerm?: string;
  @IsOptional() @IsString() creditLimit?: string; // Decimal 문자열
  @IsOptional() @IsString() @MaxLength(10) grade?: string;
  @IsString() @MaxLength(10) companyCode!: string;
}
