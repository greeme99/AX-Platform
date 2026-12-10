// 협력사 마스터 API 입력 검증(DEC-QMS-WEB-049).
import { Transform } from "class-transformer";
import { IsDateString, IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { CERT_STANDARDS, SUPPLIER_STATUSES } from "./supplier.policy";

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

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export class CreateCertificateDto {
  @IsIn(CERT_STANDARDS) standard!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(100) certNo!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(200) issuer!: string;
  @Matches(DAY) issuedOn!: string;
  @Matches(DAY) expiresOn!: string;
}
export class RenewCertificateDto {
  @Matches(DAY) expiresOn!: string;
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(100) certNo?: string;
}
export class CertificateQueryDto {
  @IsOptional() @IsIn(["VALID", "EXPIRING", "EXPIRED"]) state?: string;
}
export class CreateNoticeDto {
  @IsOptional() @Matches(CODE) supplierCode?: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(200) title!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(4000) body!: string;
  @IsOptional() @IsDateString() expiresAt?: string;
}
export class MessageQueryDto {
  @IsOptional() @Matches(CODE) supplierCode?: string;
}
