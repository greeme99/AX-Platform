// QMS 공개 API의 신뢰 경계 입력을 검증하는 DTO를 정의한다.
import { Type } from "class-transformer";
import { IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNotEmpty, IsNumberString, IsObject, IsOptional, IsString, IsUUID, IsUrl, Max, Min, ValidateNested } from "class-validator";

export class ExternalReferenceDto { @IsString() @IsNotEmpty() sourceSystem!: string; @IsString() @IsNotEmpty() referenceType!: string; @IsString() @IsNotEmpty() referenceId!: string; }
export class CharacteristicDto {
  @IsString() code!: string; @IsString() name!: string; @IsIn(["NUMERIC", "TEXT", "BOOLEAN"]) valueType!: "NUMERIC" | "TEXT" | "BOOLEAN"; @IsBoolean() required!: boolean;
  @IsOptional() @IsString() unit?: string; @IsOptional() @IsNumberString() lowerSpecLimit?: string; @IsOptional() @IsNumberString() upperSpecLimit?: string; @IsOptional() @IsArray() @IsString({ each: true }) allowedValues?: string[];
}
export class CreateSpecificationDto {
  @IsString() code!: string; @IsString() revision!: string; @IsIn(["INCOMING", "IN_PROCESS", "FINAL", "OUTGOING", "CUSTOMER_RETURN"]) inspectionType!: string;
  @IsOptional() @IsUUID() productId?: string; @IsOptional() @IsUUID() productRevisionId?: string; @IsOptional() @IsString() operationId?: string; @IsOptional() @IsString() partnerId?: string;
  @IsDateString() effectiveFrom!: string; @IsOptional() @IsDateString() effectiveTo?: string; @IsOptional() @IsString() samplingPlanCode?: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => CharacteristicDto) characteristics!: CharacteristicDto[];
}
export class UpdateSpecificationDto { @IsOptional() @IsDateString() effectiveFrom?: string; @IsOptional() @IsDateString() effectiveTo?: string; @IsOptional() @IsString() samplingPlanCode?: string; @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => CharacteristicDto) characteristics?: CharacteristicDto[]; }
export class ReviewDto { @IsIn(["APPROVED", "CHANGES_REQUESTED"]) result!: string; @IsString() @IsNotEmpty() comment!: string; }
export class CommentDto { @IsString() @IsNotEmpty() comment!: string; }
export class CloseDto { @IsString() @IsNotEmpty() closureReason!: string; }

export class CreateLotDto {
  @IsIn(["INCOMING", "IN_PROCESS", "FINAL", "OUTGOING", "CUSTOMER_RETURN"]) inspectionType!: string; @IsUUID() productId!: string; @IsOptional() @IsUUID() productRevisionId?: string;
  @IsOptional() @IsString() lotNo?: string; @IsOptional() @IsString() serialNo?: string; @IsOptional() @IsNumberString() quantity?: string;
  @IsObject() @ValidateNested() @Type(() => ExternalReferenceDto) sourceReference!: ExternalReferenceDto; @IsOptional() @IsArray() additionalReferences?: ExternalReferenceDto[];
}
export class MeasurementDto {
  @IsString() characteristicCode!: string; @IsOptional() @IsNumberString() numericValue?: string; @IsOptional() @IsString() textValue?: string; @IsOptional() @IsBoolean() booleanValue?: boolean;
  @IsDateString() measuredAt!: string; @IsOptional() @IsUUID() correctsMeasurementId?: string; @IsOptional() @IsString() correctionReason?: string;
}
export class CompleteLotDto { @IsOptional() @IsString() conditionalAcceptanceReason?: string; @IsOptional() @IsObject() approvedExceptionReference?: ExternalReferenceDto; }
export class CreateNcrDto { @IsIn(["INSPECTION", "CLAIM", "AUDIT", "SUPPLIER", "PROCESS", "TREND"]) sourceType!: string; @IsIn(["MINOR", "MAJOR", "CRITICAL"]) severity!: string; @IsString() @IsNotEmpty() description!: string; @IsOptional() @IsUUID() inspectionLotId?: string; @IsObject() affectedReference!: ExternalReferenceDto; @IsOptional() @IsArray() additionalReferences?: ExternalReferenceDto[]; }
export class ContainmentDto { @IsIn(["HOLD", "SORT", "STOP_PROCESS", "STOP_SHIPMENT", "NOTIFY_SUPPLIER"]) action!: string; @IsString() reason!: string; @IsIn(["MES", "WMS", "ERP", "CRM"]) targetSystem!: string; @IsObject() targetReference!: ExternalReferenceDto; }
export class DispositionDto { @IsIn(["USE_AS_IS", "REWORK", "REPAIR", "RETURN_TO_VENDOR", "SCRAP", "SORT"]) disposition!: string; @IsString() reason!: string; @IsIn(["MES", "WMS", "ERP"]) targetSystem!: string; @IsObject() targetReference!: ExternalReferenceDto; @IsOptional() @IsObject() concessionReference?: ExternalReferenceDto; }
export class AnalysisDto { @IsString() rootCause!: string; @IsIn(["FIVE_WHY", "FISHBONE", "FAULT_TREE", "OTHER"]) method!: string; @IsString() evidence!: string; }
export class CreateCapaDto { @IsString() title!: string; @IsObject() sourceReference!: ExternalReferenceDto; @IsDateString() dueDate!: string; }
export class UpdateCapaDto { @IsOptional() @IsString() title?: string; @IsOptional() @IsString() rootCause?: string; @IsOptional() @IsString() effectivenessCriteria?: string; @IsOptional() @IsInt() @Min(1) @Max(3650) observationDays?: number; @IsOptional() @IsDateString() dueDate?: string; }
export class CreateActionDto { @IsIn(["CORRECTIVE", "PREVENTIVE"]) actionType!: string; @IsString() description!: string; @IsString() ownerId!: string; @IsDateString() dueDate!: string; }
export class CompleteActionDto { @IsUrl() evidenceUri!: string; @IsDateString() completedAt!: string; }
export class EffectivenessDto { @IsIn(["EFFECTIVE", "NOT_EFFECTIVE"]) result!: string; @IsString() evidence!: string; @IsDateString() observedFrom!: string; @IsDateString() observedTo!: string; }
