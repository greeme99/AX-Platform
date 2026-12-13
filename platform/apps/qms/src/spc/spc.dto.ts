// SPC 설정·관리도 조회·신호 확인 API의 신뢰 경계 입력을 검증한다.
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from "class-validator";
import { TREND_BUCKETS } from "../defect/defect.policy";
import { ATTRIBUTE_CHARTS, SPC_ACTIONS, VARIABLE_CHARTS } from "./spc.policy";

const CODE = /^[^\s].{0,63}$/;

// 검사기준 특성(CharacteristicDto.spc)에 붙는 SPC 설정.
export class SpcConfigDto {
  @IsBoolean() enabled!: boolean;
  @IsIn(VARIABLE_CHARTS) chart!: (typeof VARIABLE_CHARTS)[number];
  @IsOptional() @IsInt() @Min(2) @Max(10) subgroupSize?: number;
  @IsIn(SPC_ACTIONS) action!: (typeof SPC_ACTIONS)[number];
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(8) @IsInt({ each: true }) @Min(1, { each: true }) @Max(8, { each: true }) rules?: number[];
}
export class VariableChartQueryDto {
  @Matches(CODE) specificationCode!: string;
  @Matches(CODE) characteristicCode!: string;
}
export class AttributeChartQueryDto {
  @Matches(CODE) specificationCode!: string;
  @IsIn(ATTRIBUTE_CHARTS) type!: (typeof ATTRIBUTE_CHARTS)[number];
  @IsOptional() @IsIn(TREND_BUCKETS) bucket?: (typeof TREND_BUCKETS)[number];
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}/) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}/) to?: string;
}
export class SignalQueryDto {
  @IsOptional() @IsIn(["OPEN", "ACKNOWLEDGED"]) status?: string;
  @IsOptional() @IsUUID() inspectionLotId?: string;
  @IsOptional() @Matches(CODE) specificationCode?: string;
}
export class AcknowledgeSignalDto { @IsString() @IsNotEmpty() @MaxLength(2000) note!: string; }
