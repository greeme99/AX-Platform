// 양산 전 품질계획 API의 신뢰 경계 입력을 검증한다(P8). ap는 입력받지 않고 서버가 산정한다.
import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUrl, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from "class-validator";
import { FAI_REASONS, PHASES } from "./qualityplan.policy";

const NO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const REV = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const ROW = /^R\d{2,3}$/;
const DECIMAL = /^-?\d{1,14}(\.\d{1,10})?$/;
const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export const PLAN_STATUSES = ["DRAFT", "IN_REVIEW", "ACTIVE", "SUPERSEDED"] as const;
export const FAI_STATUSES = ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED"] as const;

export class PfmeaItemDto {
  @Matches(ROW) rowId!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) processStep!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(500) failureMode!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(500) effect!: string;
  @IsInt() @Min(1) @Max(10) severity!: number;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(500) cause!: string;
  @IsInt() @Min(1) @Max(10) occurrence!: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500) preventionControl?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500) detectionControl?: string;
  @IsInt() @Min(1) @Max(10) detection!: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) recommendedAction?: string;
  @IsOptional() @IsString() @MaxLength(64) characteristicCode?: string;
}
export class CreatePfmeaDto {
  @Matches(NO) pfmeaNo!: string;
  @Matches(REV) revision!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) title!: string;
  @IsUUID() productId!: string;
  @IsOptional() @IsUUID() productRevisionId?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(300) @ValidateNested({ each: true }) @Type(() => PfmeaItemDto) items!: PfmeaItemDto[];
}
export class UpdatePfmeaDto {
  @IsOptional() @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) title?: string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(300) @ValidateNested({ each: true }) @Type(() => PfmeaItemDto) items?: PfmeaItemDto[];
}

export class ControlPlanItemDto {
  @IsString() @IsNotEmpty() @MaxLength(64) characteristicCode!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) name!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) processStep!: string;
  @IsOptional() @IsIn(["CC", "SC"]) specialCharacteristic?: "CC" | "SC";
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(500) method!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(100) sampleSize!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(100) frequency!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(1000) reactionPlan!: string;
  @IsOptional() @Matches(ROW) pfmeaRowId?: string;
}
export class CreateControlPlanDto {
  @Matches(NO) planNo!: string;
  @Matches(REV) revision!: string;
  @IsIn(PHASES) phase!: (typeof PHASES)[number];
  @IsUUID() productId!: string;
  @IsOptional() @IsUUID() pfmeaId?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(300) @ValidateNested({ each: true }) @Type(() => ControlPlanItemDto) items!: ControlPlanItemDto[];
}
export class UpdateControlPlanDto {
  @IsOptional() @IsIn(PHASES) phase?: (typeof PHASES)[number];
  @IsOptional() @IsUUID() pfmeaId?: string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(300) @ValidateNested({ each: true }) @Type(() => ControlPlanItemDto) items?: ControlPlanItemDto[];
}
export class PlanQueryDto {
  @IsOptional() @IsIn(PLAN_STATUSES) status?: string;
  @IsOptional() @IsUUID() productId?: string;
}

export class CreateFaiDto {
  @Matches(NO) faiNo!: string;
  @IsUUID() controlPlanId!: string;
  @IsIn(FAI_REASONS) reason!: (typeof FAI_REASONS)[number];
}
export class FaiMeasureDto {
  @IsString() @IsNotEmpty() @MaxLength(64) characteristicCode!: string;
  @IsOptional() @Matches(DECIMAL) numericValue?: string;
  @IsOptional() @IsString() @MaxLength(1000) textValue?: string;
  @IsOptional() @IsBoolean() booleanValue?: boolean;
}
export class FaiSubmitDto {
  @IsOptional() @IsUUID() ncrId?: string;
  @IsOptional() @IsUrl({ protocols: ["http", "https"], require_protocol: true }) @MaxLength(2000) evidenceUri?: string;
}
export class FaiRejectDto extends FaiSubmitDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string;
}
export class FaiQueryDto {
  @IsOptional() @IsIn(FAI_STATUSES) status?: string;
  @IsOptional() @IsUUID() controlPlanId?: string;
}
