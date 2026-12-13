// 품질비용 API 입력 검증(DEC-QMS-WEB-045). 분류·STANDARD_RATE 금액·역분개 금액은 서버가 정한다.
import { Transform } from "class-transformer";
import { IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from "class-validator";
import { BASES, ELEMENT_CODES, PERIOD, RATE_KINDS, SOURCE_TYPES } from "./copq.policy";

const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_AMOUNT = 1e13;
const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);
const money = () => IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false });

export class CreateCopqRateDto {
  @IsIn(RATE_KINDS) kind!: (typeof RATE_KINDS)[number];
  @IsOptional() @IsUUID() productId?: string;
  @money() @Min(0.01) @Max(MAX_AMOUNT) amount!: number;
  @Matches(DATE) effectiveFrom!: string;
}
export class CopqRateQueryDto {
  @IsOptional() @IsIn(RATE_KINDS) kind?: string;
  @IsOptional() @IsUUID() productId?: string;
}

export class CreateCopqEntryDto {
  @Matches(PERIOD) period!: string;
  @IsIn(ELEMENT_CODES) element!: string;
  @IsIn(BASES) basis!: (typeof BASES)[number];
  @IsOptional() @money() @Min(0.01) @Max(MAX_AMOUNT) amount?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 6 }) @Min(0.000001) @Max(1e9) quantity?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(1e6) hours?: number;
  @IsIn(SOURCE_TYPES) sourceType!: (typeof SOURCE_TYPES)[number];
  @IsOptional() @IsUUID() sourceId?: string;
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @Matches(CODE) defectCode?: string;
  @IsOptional() @Matches(CODE) supplierCode?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) memo?: string;
}
export class CopqEntryQueryDto {
  @IsOptional() @Matches(PERIOD) period?: string;
  @IsOptional() @IsIn(SOURCE_TYPES) sourceType?: string;
  @IsOptional() @IsUUID() sourceId?: string;
  @IsOptional() @Matches(CODE) supplierCode?: string;
}
export class ReasonDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string;
}
export class CopqSuggestionQueryDto {
  @IsIn(["NCR", "COMPLAINT"]) sourceType!: "NCR" | "COMPLAINT";
  @IsUUID() sourceId!: string;
}
export class RevenueDto {
  @money() @Min(0) @Max(1e15) revenue!: number;
}
export class CopqRangeQueryDto {
  @IsOptional() @Matches(PERIOD) from?: string;
  @IsOptional() @Matches(PERIOD) to?: string;
}

export class CreateChargebackDto {
  @Matches(CODE) supplierCode!: string;
  @IsOptional() @IsUUID() scarId?: string;
  @Matches(PERIOD) period!: string;
  @money() @Min(0.01) @Max(MAX_AMOUNT) claimedAmount!: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) memo?: string;
}
export class RecoverChargebackDto {
  @money() @Min(0.01) @Max(MAX_AMOUNT) amount!: number;
}
export class ChargebackQueryDto {
  @IsOptional() @IsIn(["OPEN", "SETTLED", "WAIVED"]) status?: string;
  @IsOptional() @Matches(CODE) supplierCode?: string;
}
