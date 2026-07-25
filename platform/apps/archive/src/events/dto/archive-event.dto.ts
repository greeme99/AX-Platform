// 수집 요청 DTO — CloudEvent 봉투 (ADR-005, 문서 26 §4.1).
// ⚠ 타입 필터·스키마 검증을 하지 않는다(26 §3). 등록되지 않은 타입도 그대로 받아야 장애 시 원문이 유실되지 않는다.
// 여기서 검증하는 것은 "봉투로서 최소 필수 필드"뿐이다.
import { IsISO8601, IsObject, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class ArchiveEventDto {
  /** CloudEvent id — 멱등 PK. */
  @IsString() @MinLength(1) @MaxLength(64) id!: string;

  @IsString() @MinLength(1) @MaxLength(200) type!: string;
  @IsString() @MinLength(1) @MaxLength(100) source!: string;

  /** CloudEvent time (발생 시각, RFC3339). */
  @IsISO8601() time!: string;

  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @IsOptional() @IsString() @MaxLength(20) specversion?: string;

  /** 봉투 전체를 payload로 보관하므로 data는 자유 형식이다. */
  @IsOptional() @IsObject() data?: Record<string, unknown>;
}

export interface ArchiveResult {
  stored: number;
  duplicated: number;
  rejected: number;
}
