// R1.2 RoHS/REACH 규제 준수 및 R1.3 EOL/대체부품 입력을 검증한다.
import { IsDateString, IsEnum, IsOptional, IsString, IsUUID, MaxLength } from "class-validator";
import { ComplianceStatus, LifecycleRisk } from "../../../node_modules/.prisma-plm/client";

export class UpsertComplianceDto {
  @IsOptional() @IsEnum(ComplianceStatus) rohsStatus?: ComplianceStatus;
  @IsOptional() @IsEnum(ComplianceStatus) reachStatus?: ComplianceStatus;
  @IsOptional() @IsString() @MaxLength(200) certificateRef?: string;
  @IsOptional() @IsDateString({ strict: true }) certificateExpiresAt?: string;
  @IsOptional() @IsEnum(LifecycleRisk) lifecycleRisk?: LifecycleRisk;
  @IsOptional() @IsDateString({ strict: true }) eolDate?: string;
  @IsOptional() @IsUUID() replacementProductId?: string;
}
