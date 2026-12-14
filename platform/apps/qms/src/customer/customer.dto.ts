// 고객 마스터 API 입력 검증(DEC-QMS-WEB-050-1). SLA 세부 검증은 customer.policy의 parseSla가 한다.
import { Transform } from "class-transformer";
import { IsBoolean, IsEmail, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, Matches, MaxLength, Max, Min } from "class-validator";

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

// 고객 포털 불만 접수. 불만 번호·접수 시각·고객 코드는 서버가 정한다(요청 값 무시·거부).
export class PortalComplaintDto {
  @IsOptional() @Transform(trim) @IsString() @MaxLength(128) customerReference?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(128) lotNo?: string;
  @IsOptional() @Matches(/^\d{1,12}(\.\d{1,6})?$/) quantity?: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(4000) description!: string;
  @IsIn(["MINOR", "MAJOR", "CRITICAL"]) severity!: string;
}

// 고객용 8D 요약. 필드 4개 외에는 받지 않는다(전역 forbidNonWhitelisted).
export class CustomerSummaryDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) problem!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) containment!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) rootCause!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) correctiveAction!: string;
}

export class CreateInquiryDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) question!: string;
}
export class AnswerInquiryDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(4000) answer!: string;
}

export class ConfirmClosureDto {
  @IsIn(["ACCEPT", "REJECT"]) decision!: "ACCEPT" | "REJECT";
  @IsInt() @Min(1) @Max(5) satisfaction!: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) comment?: string;
}
