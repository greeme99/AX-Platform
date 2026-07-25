// CRM 공개 API의 영업·서비스·Claim 입력을 신뢰 경계에서 검증한다.
import { IsDateString, IsEmail, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from "class-validator";

const DECIMAL_AMOUNT = /^\d{1,14}(?:\.\d{1,4})?$/;

export class CreateLeadDto {
  @IsString() @MinLength(1) @MaxLength(200) prospectName!: string;
  @IsOptional() @IsString() @MaxLength(100) contactName?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() @MaxLength(50) phone?: string;
  @IsOptional() @IsString() @MaxLength(50) source?: string;
}
export class UpdateLeadDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) prospectName?: string;
  @IsOptional() @IsString() @MaxLength(100) contactName?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() @MaxLength(50) phone?: string;
  @IsOptional() @IsString() @MaxLength(50) source?: string;
}
export class QualifyLeadDto {
  @IsIn(["START", "QUALIFY", "DISQUALIFY"]) decision!: "START" | "QUALIFY" | "DISQUALIFY";
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
export class ConvertLeadDto {
  @IsOptional() @IsUUID() erpCustomerId?: string;
  @IsString() @MinLength(1) @MaxLength(200) opportunityName!: string;
  @IsOptional() @Matches(DECIMAL_AMOUNT) expectedAmount?: string;
  @IsString() @MinLength(3) @MaxLength(3) currency!: string;
  @IsOptional() @IsDateString() expectedCloseDate?: string;
}

export class CreateContactDto {
  @IsOptional() @IsUUID() erpCustomerId?: string;
  @IsString() @MinLength(1) @MaxLength(100) fullName!: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() @MaxLength(50) phone?: string;
  @IsOptional() @IsIn(["EMAIL", "PHONE", "NONE"]) preferredChannel?: "EMAIL" | "PHONE" | "NONE";
  @IsOptional() @IsIn(["UNKNOWN", "GRANTED", "WITHDRAWN"]) consentStatus?: "UNKNOWN" | "GRANTED" | "WITHDRAWN";
}
export class UpdateContactDto {
  @IsOptional() @IsUUID() erpCustomerId?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) fullName?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() @MaxLength(50) phone?: string;
  @IsOptional() @IsIn(["EMAIL", "PHONE", "NONE"]) preferredChannel?: "EMAIL" | "PHONE" | "NONE";
  @IsOptional() @IsIn(["UNKNOWN", "GRANTED", "WITHDRAWN"]) consentStatus?: "UNKNOWN" | "GRANTED" | "WITHDRAWN";
}

export class CreateOpportunityDto {
  @IsOptional() @IsUUID() erpCustomerId?: string;
  @IsOptional() @IsUUID() contactId?: string;
  @IsString() @MinLength(1) @MaxLength(200) name!: string;
  @IsOptional() @Matches(DECIMAL_AMOUNT) expectedAmount?: string;
  @IsString() @MinLength(3) @MaxLength(3) currency!: string;
  @IsOptional() @IsDateString() expectedCloseDate?: string;
}
export class UpdateOpportunityDto {
  @IsOptional() @IsUUID() erpCustomerId?: string;
  @IsOptional() @IsUUID() contactId?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) name?: string;
  @IsOptional() @Matches(DECIMAL_AMOUNT) expectedAmount?: string;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(3) currency?: string;
  @IsOptional() @IsInt() @Min(0) @Max(100) probability?: number;
  @IsOptional() @IsDateString() expectedCloseDate?: string;
}
export class ChangeOpportunityStageDto {
  @IsIn(["DISCOVERY", "PROPOSAL", "NEGOTIATION", "WON", "LOST"]) stage!: "DISCOVERY" | "PROPOSAL" | "NEGOTIATION" | "WON" | "LOST";
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
export class RequestHandoffDto {
  @IsIn(["QUOTATION", "SALES_ORDER"]) handoffType!: "QUOTATION" | "SALES_ORDER";
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class CreateInteractionDto {
  @IsOptional() @IsUUID() erpCustomerId?: string;
  @IsOptional() @IsUUID() contactId?: string;
  @IsOptional() @IsUUID() opportunityId?: string;
  @IsIn(["MEETING", "PHONE", "EMAIL", "NOTE"]) channel!: "MEETING" | "PHONE" | "EMAIL" | "NOTE";
  @IsString() @MinLength(1) @MaxLength(200) subject!: string;
  @IsOptional() @IsString() @MaxLength(10000) content?: string;
  @IsDateString() occurredAt!: string;
}

export class CreateServiceRequestDto {
  @IsUUID() erpCustomerId!: string;
  @IsOptional() @IsUUID() contactId?: string;
  @IsString() @MinLength(1) @MaxLength(200) title!: string;
  @IsString() @MinLength(1) @MaxLength(10000) description!: string;
  @IsIn(["LOW", "NORMAL", "HIGH", "CRITICAL"]) priority!: "LOW" | "NORMAL" | "HIGH" | "CRITICAL";
}
export class AssignServiceRequestDto {
  @IsString() @IsNotEmpty() @MaxLength(100) queue!: string;
  @IsString() @IsNotEmpty() @MaxLength(100) assigneeId!: string;
}
export class ChangeServiceRequestStatusDto {
  @IsIn(["IN_PROGRESS", "WAITING_CUSTOMER"]) status!: "IN_PROGRESS" | "WAITING_CUSTOMER";
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
export class ResolveServiceRequestDto {
  @IsString() @IsNotEmpty() @MaxLength(50) resolutionCode!: string;
  @IsString() @IsNotEmpty() @MaxLength(5000) resolutionNote!: string;
}

export class CreateCustomerClaimDto {
  @IsUUID() erpCustomerId!: string;
  @IsOptional() @IsUUID() contactId?: string;
  @IsOptional() @IsUUID() productId?: string;
  @IsString() @MinLength(1) @MaxLength(200) title!: string;
  @IsString() @MinLength(1) @MaxLength(10000) description!: string;
  @IsIn(["LOW", "NORMAL", "HIGH", "CRITICAL"]) severity!: "LOW" | "NORMAL" | "HIGH" | "CRITICAL";
}
export class CloseCustomerClaimDto { @IsString() @IsNotEmpty() @MaxLength(10000) customerResponse!: string; }
export class RejectInsightDto { @IsString() @IsNotEmpty() @MaxLength(500) reason!: string; }
