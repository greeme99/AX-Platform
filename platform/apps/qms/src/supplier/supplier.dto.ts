// 협력사 마스터 API 입력 검증(DEC-QMS-WEB-049).
import { Transform } from "class-transformer";
import { IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { SUPPLIER_STATUSES } from "./supplier.policy";

const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class CreateSupplierDto {
  @Matches(CODE) code!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) name!: string;
  @IsOptional() @IsEmail() @MaxLength(254) contactEmail?: string;
}
export class UpdateSupplierDto {
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) name?: string;
  @IsOptional() @IsEmail() @MaxLength(254) contactEmail?: string;
}
export class SupplierQueryDto {
  @IsOptional() @IsIn(SUPPLIER_STATUSES) status?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(64) q?: string;
}
export class StatusRequestDto {
  @IsIn(SUPPLIER_STATUSES) status!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string;
}
export class StatusDecisionDto {
  @IsIn(["APPROVED", "REJECTED"]) decision!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) note?: string;
}
