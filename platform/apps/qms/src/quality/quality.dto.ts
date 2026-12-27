// QMS 공개 API의 신뢰 경계 입력을 검증하는 DTO를 정의한다.
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNotEmpty, IsNumberString, IsObject, IsOptional, IsString, IsUUID, IsUrl, Matches, Max, MaxLength, Min, ValidateNested } from "class-validator";
import { QUANTITY } from "../defect/defect.policy";
import { SamplingConfigDto } from "../sampling/sampling.dto";
import { SpcConfigDto } from "../spc/spc.dto";

// 문서 번호·작업장 코드(DEC-QMS-WEB-027). 문서 번호 규칙은 document.dto와 같다.
const DOC_NO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const WORK_CENTER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// Decimal(24,10)에 들어가는 십진수. 지수 표기·초과 자릿수는 400.
const DECIMAL = /^-?\d{1,14}(\.\d{1,10})?$/;

// 보안 검토 L10. 외부 참조 값 길이를 제한한다(일괄 NCR 본문 크기).
export class ExternalReferenceDto { @IsString() @IsNotEmpty() @MaxLength(128) sourceSystem!: string; @IsString() @IsNotEmpty() @MaxLength(128) referenceType!: string; @IsString() @IsNotEmpty() @MaxLength(128) referenceId!: string; }
export class CharacteristicDto {
  @IsString() code!: string; @IsString() name!: string; @IsIn(["NUMERIC", "TEXT", "BOOLEAN"]) valueType!: "NUMERIC" | "TEXT" | "BOOLEAN"; @IsBoolean() required!: boolean;
  @IsOptional() @IsString() unit?: string; @IsOptional() @Matches(DECIMAL) lowerSpecLimit?: string; @IsOptional() @Matches(DECIMAL) upperSpecLimit?: string; @IsOptional() @IsArray() @IsString({ each: true }) allowedValues?: string[];
  // DEC-QMS-WEB-018. 수치 특성의 SPC 관리도·규칙·위반 처리 설정.
  @IsOptional() @IsObject() @ValidateNested() @Type(() => SpcConfigDto) spc?: SpcConfigDto;
  // DEC-QMS-WEB-019. true면 측정에 교정 유효 계측기(equipmentId)가 필수.
  @IsOptional() @IsBoolean() gaugeRequired?: boolean;
}
export class CreateSpecificationDto {
  @IsString() code!: string; @IsString() revision!: string; @IsIn(["INCOMING", "IN_PROCESS", "FINAL", "OUTGOING", "CUSTOMER_RETURN"]) inspectionType!: string;
  @IsOptional() @IsUUID() productId?: string; @IsOptional() @IsUUID() productRevisionId?: string; @IsOptional() @IsString() operationId?: string; @IsOptional() @IsString() partnerId?: string;
  @IsDateString() effectiveFrom!: string; @IsOptional() @IsDateString() effectiveTo?: string; @IsOptional() @IsString() samplingPlanCode?: string;
  @IsOptional() @IsObject() @ValidateNested() @Type(() => SamplingConfigDto) sampling?: SamplingConfigDto;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @Matches(DOC_NO, { each: true }) workInstructions?: string[];
  @IsArray() @ValidateNested({ each: true }) @Type(() => CharacteristicDto) characteristics!: CharacteristicDto[];
}
export class UpdateSpecificationDto { @IsOptional() @IsDateString() effectiveFrom?: string; @IsOptional() @IsDateString() effectiveTo?: string; @IsOptional() @IsString() samplingPlanCode?: string; @IsOptional() @IsObject() @ValidateNested() @Type(() => SamplingConfigDto) sampling?: SamplingConfigDto; @IsOptional() @IsArray() @ArrayMaxSize(10) @Matches(DOC_NO, { each: true }) workInstructions?: string[]; @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => CharacteristicDto) characteristics?: CharacteristicDto[]; }
export class ReviewDto { @IsIn(["APPROVED", "CHANGES_REQUESTED"]) result!: string; @IsString() @IsNotEmpty() comment!: string; }
export class CommentDto { @IsString() @IsNotEmpty() comment!: string; }
export class CloseDto { @IsString() @IsNotEmpty() closureReason!: string; }

export class MesCorrelationDto {
  @IsString() @IsNotEmpty() @MaxLength(128) productionResultId!: string;
  @IsString() @IsNotEmpty() @MaxLength(128) workOrderId!: string;
  @IsString() @IsNotEmpty() @MaxLength(128) lotId!: string;
}
export class CreateLotDto {
  @IsIn(["INCOMING", "IN_PROCESS", "FINAL", "OUTGOING", "CUSTOMER_RETURN"]) inspectionType!: string; @IsUUID() productId!: string; @IsOptional() @IsUUID() productRevisionId?: string;
  @IsOptional() @IsUUID() specificationId?: string;
  @IsOptional() @IsString() lotNo?: string; @IsOptional() @IsString() serialNo?: string; @IsOptional() @IsNumberString() quantity?: string;
  @IsOptional() @Matches(WORK_CENTER) workCenter?: string;
  @IsOptional() @Matches(WORK_CENTER) supplierCode?: string;
  @IsOptional() @IsBoolean() supplierStatusAcknowledged?: boolean;
  @IsObject() @ValidateNested() @Type(() => ExternalReferenceDto) sourceReference!: ExternalReferenceDto; @IsOptional() @IsArray() additionalReferences?: ExternalReferenceDto[];
  @IsOptional() @IsObject() @ValidateNested() @Type(() => MesCorrelationDto) mesCorrelation?: MesCorrelationDto;
}
export class MeasurementDto {
  @IsString() characteristicCode!: string; @IsOptional() @Matches(DECIMAL) numericValue?: string; @IsOptional() @IsString() textValue?: string; @IsOptional() @IsBoolean() booleanValue?: boolean;
  @IsDateString() measuredAt!: string; @IsOptional() @IsUUID() correctsMeasurementId?: string; @IsOptional() @IsString() @MaxLength(1000) correctionReason?: string;
  @IsOptional() @IsUUID() equipmentId?: string;
}
export class CompleteLotDto {
  @IsOptional() @IsString() conditionalAcceptanceReason?: string; @IsOptional() @IsObject() approvedExceptionReference?: ExternalReferenceDto;
  // DEC-QMS-WEB-025. 샘플링 계획이 있는 Lot은 실제 검사 수와 부적합 수를 함께 제출한다.
  @IsOptional() @IsInt() @Min(0) @Max(100_000_000) sampleInspected?: number; @IsOptional() @IsInt() @Min(0) @Max(100_000_000) nonconformingCount?: number;
}
export class CreateNcrDto { @IsIn(["INSPECTION", "CLAIM", "AUDIT", "SUPPLIER", "PROCESS", "TREND"]) sourceType!: string; @IsIn(["MINOR", "MAJOR", "CRITICAL"]) severity!: string; @IsString() @IsNotEmpty() description!: string; @IsOptional() @IsUUID() inspectionLotId?: string; @IsObject() affectedReference!: ExternalReferenceDto; @IsOptional() @IsArray() additionalReferences?: ExternalReferenceDto[];
  // DEC-QMS-WEB-015 불량 카탈로그 코드(defect.dto DefectFieldsDto와 같은 규칙).
  @IsOptional() @IsArray() @ArrayMaxSize(10) @Matches(/^[A-Z0-9][A-Z0-9_-]{0,63}$/, { each: true }) defectCodes?: string[]; @IsOptional() @Matches(/^[A-Z0-9][A-Z0-9_-]{0,63}$/) defectLocation?: string; @IsOptional() @Matches(QUANTITY) quantity?: string; }
export class ContainmentDto { @IsIn(["HOLD", "SORT", "STOP_PROCESS", "STOP_SHIPMENT", "NOTIFY_SUPPLIER"]) action!: string; @IsString() reason!: string; @IsIn(["MES", "WMS", "ERP", "CRM"]) targetSystem!: string; @IsObject() targetReference!: ExternalReferenceDto; }
export class DispositionDto { @IsIn(["USE_AS_IS", "REWORK", "REPAIR", "RETURN_TO_VENDOR", "SCRAP", "SORT"]) disposition!: string; @IsString() reason!: string; @IsIn(["MES", "WMS", "ERP"]) targetSystem!: string; @IsObject() targetReference!: ExternalReferenceDto; @IsOptional() @IsObject() concessionReference?: ExternalReferenceDto; }
export class AnalysisDto { @IsString() rootCause!: string; @IsIn(["FIVE_WHY", "FISHBONE", "FAULT_TREE", "OTHER"]) method!: string; @IsString() evidence!: string; }
export class CreateCapaDto { @IsString() title!: string; @IsObject() sourceReference!: ExternalReferenceDto; @IsDateString() dueDate!: string; }
export class UpdateCapaDto { @IsOptional() @IsString() title?: string; @IsOptional() @IsString() rootCause?: string; @IsOptional() @IsString() effectivenessCriteria?: string; @IsOptional() @IsInt() @Min(1) @Max(3650) observationDays?: number; @IsOptional() @IsDateString() dueDate?: string; }
export class CreateActionDto { @IsIn(["CORRECTIVE", "PREVENTIVE"]) actionType!: string; @IsString() description!: string; @IsString() ownerId!: string; @IsDateString() dueDate!: string; }
export class CompleteActionDto { @IsUrl() evidenceUri!: string; @IsDateString() completedAt!: string; }
export class EffectivenessDto { @IsIn(["EFFECTIVE", "NOT_EFFECTIVE"]) result!: string; @IsString() evidence!: string; @IsDateString() observedFrom!: string; @IsDateString() observedTo!: string; }
