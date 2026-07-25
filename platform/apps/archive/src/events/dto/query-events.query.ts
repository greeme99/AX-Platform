// 조회 쿼리 DTO (문서 26 §4.2). 운영 진단·P4 EIS용. 초기 구현은 최소 범위.
import { Type } from 'class-transformer';
import { IsISO8601, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class QueryEventsDto {
  /** 이벤트 타입. 끝에 `*`를 붙이면 접두 일치. 예 `com.ax.plm.*` */
  @IsOptional() @IsString() @MaxLength(200) type?: string;

  @IsOptional() @IsString() @MaxLength(100) source?: string;

  /** event_time 범위 (RFC3339). */
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) size = 50;
}
