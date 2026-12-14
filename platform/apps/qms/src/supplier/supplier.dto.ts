// 협력사 마스터 API 입력 검증(DEC-QMS-WEB-049).
import { Transform } from "class-transformer";
import { IsBoolean, IsDateString, IsEmail, IsIn, IsInt, Max, Min, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { PPAP_RESULTS } from "./ppap-submission.policy";
import { SQA_AUDIT_NO, SQA_GRADES, SQA_RESULTS } from "./sqa.policy";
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

// 협력사 감사(SQA, DEC-QMS-WEB-049-7)
export class CreateSupplierAuditDto {
  @Matches(SQA_AUDIT_NO) auditNo!: string;
  @Matches(CODE) supplierCode!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) title!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) scope!: string;
  @Matches(DAY) plannedDate!: string;
}
export class SupplierAuditQueryDto {
  @IsOptional() @Matches(CODE) supplierCode?: string;
  @IsOptional() @IsIn(["PLANNED", "IN_PROGRESS", "COMPLETED", "CLOSED"]) status?: string;
}
export class AnswerSqaDto {
  @IsIn(SQA_RESULTS) result!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) note?: string;
}
export class SqaFindingDto {
  @IsOptional() @Matches(/^Q\d{2}$/) checklistCode?: string;
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(32) clause?: string;
  @IsIn(SQA_GRADES) grade!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(3000) description!: string;
}
export class SqaScarDto {
  @IsDateString() dueAt!: string;
}

// 협력사 PPAP 제출(DEC-QMS-WEB-049-8)
export class PpapCreateDto {
  @Matches(/^[A-Za-z0-9][A-Za-z0-9._\/-]{0,63}$/) partNo!: string;
  @Matches(/^[A-Za-z0-9._-]{1,32}$/) partRevision!: string;
  @IsInt() @Min(1) @Max(5) level!: number;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string;
}
export class PpapElementDto {
  @IsBoolean() notApplicable!: boolean;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) note?: string;
}
export class PpapReviewDto {
  @IsIn(PPAP_RESULTS) result!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) comment?: string;
}
export class PpapQueryDto {
  @IsOptional() @Matches(CODE) supplierCode?: string;
  @IsOptional() @IsIn(["DRAFT", "SUBMITTED", "APPROVED", "INTERIM"]) status?: string;
}
