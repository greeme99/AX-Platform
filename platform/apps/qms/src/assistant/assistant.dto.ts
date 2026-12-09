// AI-assistant 질의 입력 검증(P9).
import { Transform } from "class-transformer";
import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";
import { DRAFT_KINDS, INSIGHT_KINDS } from "./assistant.policy";

export class AskDto {
  @Transform(({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value)) @IsString() @MinLength(2) @MaxLength(1000) question!: string;
}

// DEC-QMS-WEB-047 초안·해석 입력. 초안은 상황 설명(자유 텍스트), 해석은 대상 키만 받는다.

export class DraftDto {
  @IsIn(DRAFT_KINDS) kind!: string;
  @Transform(({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value)) @IsString() @MinLength(5) @MaxLength(2000) situation!: string;
}
export class InsightDto {
  @IsIn(INSIGHT_KINDS) kind!: string;
  @IsOptional() @Matches(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/) specificationCode?: string;
  @IsOptional() @Matches(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/) characteristicCode?: string;
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) from?: string;
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) to?: string;
}
