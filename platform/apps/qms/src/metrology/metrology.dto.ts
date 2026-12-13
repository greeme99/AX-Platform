// 계측기 마스터·교정 기록·MSA 연구 API의 신뢰 경계 입력을 검증한다(P4).
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsIn, IsInt, IsNotEmpty, IsNumber, IsObject, IsPositive, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from "class-validator";
import { ExternalReferenceDto } from "../quality/quality.dto";
import { CALIBRATION_RESULTS, EQUIPMENT_CATEGORIES, EQUIPMENT_STATUSES, GRR_MAX_VALUES, MAINTENANCE_RESULTS, TYPE1_MIN_SAMPLES } from "./metrology.policy";

const CODE = /^[A-Z0-9][A-Z0-9_.-]{0,63}$/;
const DECIMAL = /^\d{1,14}(\.\d{1,10})?$/;
const finite = { allowNaN: false, allowInfinity: false };
// 생략(undefined)만 허용하고 null은 검증한다(@IsOptional은 null도 통과시켜 Prisma 500이나 필드 비움이 된다).
const Optional = () => ValidateIf((_, value) => value !== undefined);

export class CreateEquipmentDto {
  @Matches(CODE) code!: string;
  @IsString() @IsNotEmpty() @MaxLength(200) name!: string;
  // 생략 시 GAUGE. 교정 주기는 GAUGE에서만 필수(서비스에서 검증).
  @Optional() @IsIn(EQUIPMENT_CATEGORIES) equipmentCategory?: (typeof EQUIPMENT_CATEGORIES)[number];
  @Optional() @IsString() @MaxLength(64) equipmentType?: string;
  @Optional() @IsString() @MaxLength(128) location?: string;
  @Optional() @Matches(DECIMAL) resolution?: string;
  @Optional() @IsInt() @Min(1) @Max(3650) calibrationIntervalDays?: number;
  @Optional() @IsInt() @Min(1) @Max(3650) maintenanceIntervalDays?: number;
  @Optional() @IsInt() @Min(1) @Max(1000000) usageLimit?: number;
}
// 코드·구분은 바꾸지 않는다(측정·교정 기록이 참조). 상태 RETIRED는 되돌릴 수 없다.
export class UpdateEquipmentDto {
  @Optional() @IsString() @IsNotEmpty() @MaxLength(200) name?: string;
  @Optional() @IsString() @MaxLength(64) equipmentType?: string;
  @Optional() @IsString() @MaxLength(128) location?: string;
  @Optional() @Matches(DECIMAL) resolution?: string;
  @Optional() @IsInt() @Min(1) @Max(3650) calibrationIntervalDays?: number;
  @Optional() @IsInt() @Min(1) @Max(3650) maintenanceIntervalDays?: number;
  @Optional() @IsInt() @Min(1) @Max(1000000) usageLimit?: number;
  @Optional() @IsIn(EQUIPMENT_STATUSES) status?: (typeof EQUIPMENT_STATUSES)[number];
  @Optional() @IsString() @MaxLength(1000) reason?: string;
}
export class EquipmentQueryDto {
  @Optional() @IsIn(EQUIPMENT_STATUSES) status?: string;
  @Optional() @IsIn(EQUIPMENT_CATEGORIES) category?: string;
  @Optional() @Type(() => Number) @IsInt() @Min(0) @Max(3650) dueWithinDays?: number;
}
export class MaintenanceDto {
  @IsDateString() maintainedAt!: string;
  @IsIn(MAINTENANCE_RESULTS) result!: (typeof MAINTENANCE_RESULTS)[number];
  @Optional() @IsDateString() dueAt?: string;
  @Optional() @IsString() @MaxLength(2000) note?: string;
  @Optional() @IsUUID() correctsRecordId?: string;
  @Optional() @IsString() @MaxLength(1000) correctionReason?: string;
}
export class CalibrationDto {
  @IsDateString() calibratedAt!: string;
  @IsIn(CALIBRATION_RESULTS) result!: (typeof CALIBRATION_RESULTS)[number];
  @Optional() @IsDateString() dueAt?: string;
  @Optional() @IsObject() @ValidateNested() @Type(() => ExternalReferenceDto) certificateReference?: ExternalReferenceDto;
  @Optional() @IsString() @MaxLength(2000) note?: string;
  @Optional() @IsUUID() correctsRecordId?: string;
  @Optional() @IsString() @MaxLength(1000) correctionReason?: string;
}

export class GrrObservationDto {
  @IsString() @IsNotEmpty() @MaxLength(64) part!: string;
  @IsString() @IsNotEmpty() @MaxLength(64) operator!: string;
  @IsNumber(finite) value!: number;
}
export class CreateMsaStudyDto {
  @IsIn(["TYPE1", "GRR"]) studyType!: "TYPE1" | "GRR";
  @IsUUID() equipmentId!: string;
  @Optional() @IsString() @MaxLength(64) characteristicCode?: string;
  // 공차(USL − LSL). TYPE1 필수, GRR 선택(%Tolerance 계산).
  @Optional() @IsNumber(finite) @IsPositive() tolerance?: number;
  // TYPE1: 기준 시편 참값과 반복 측정값.
  @Optional() @IsNumber(finite) reference?: number;
  @Optional() @IsArray() @ArrayMinSize(TYPE1_MIN_SAMPLES) @ArrayMaxSize(1000) @IsNumber(finite, { each: true }) values?: number[];
  // GRR: 부품·평가자·측정값 행. 균형 설계(모든 평가자가 모든 부품을 같은 횟수)여야 한다.
  @Optional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(GRR_MAX_VALUES) @ValidateNested({ each: true }) @Type(() => GrrObservationDto) observations?: GrrObservationDto[];
}
export class MsaQueryDto { @Optional() @IsUUID() equipmentId?: string; }
