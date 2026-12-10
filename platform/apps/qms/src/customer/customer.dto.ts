// 고객 마스터 API 입력 검증(DEC-QMS-WEB-050-1). SLA 세부 검증은 customer.policy의 parseSla가 한다.
import { Transform } from "class-transformer";
import { IsBoolean, IsEmail, IsNotEmpty, IsObject, IsOptional, IsString, Matches, MaxLength } from "class-validator";

const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class CreateCustomerDto {
  @Matches(CODE) code!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) name!: string;
  @IsOptional() @IsEmail() @MaxLength(254) contactEmail?: string;
  @IsOptional() @IsBoolean() portalEnabled?: boolean;
  @IsOptional() @IsObject() sla?: Record<string, unknown>;
}
export class UpdateCustomerDto {
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) name?: string;
  @IsOptional() @IsEmail() @MaxLength(254) contactEmail?: string;
  @IsOptional() @IsBoolean() portalEnabled?: boolean;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsObject() sla?: Record<string, unknown>;
}
export class CustomerQueryDto {
  @IsOptional() @Transform(trim) @IsString() @MaxLength(64) q?: string;
}
