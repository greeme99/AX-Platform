// 알림 이력 조회 쿼리의 신뢰 경계 입력을 검증한다(P10).
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, Max, Min, ValidateNested } from "class-validator";
import { CHANNELS, MAX_SUBSCRIPTION_ITEMS, STATUSES, SUBSCRIBABLE_EVENTS } from "./notification.policy";

export class DeliveryQueryDto {
  @IsOptional() @IsIn(STATUSES) status?: string;
  @IsOptional() @IsIn(CHANNELS) channel?: string;
  // DEC-QMS-WEB-056-4. 이력 조회 필터: 이벤트(일일 요약은 digest.daily)·기간·건수(기본 100, 최대 500).
  @IsOptional() @IsIn(SUBSCRIBABLE_EVENTS) eventType?: string;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) limit?: number;
}
export class DeliverySummaryQueryDto {
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
}

// DEC-QMS-WEB-056-1. 본인 구독 설정(이벤트×채널 on/off). 같은 이벤트×채널 중복은 서비스가 422로 막는다.
export class SubscriptionItemDto {
  @IsIn(SUBSCRIBABLE_EVENTS) eventType!: string;
  @IsIn(CHANNELS) channel!: string;
  @IsBoolean() enabled!: boolean;
}
export class SetSubscriptionsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_SUBSCRIPTION_ITEMS) @ValidateNested({ each: true }) @Type(() => SubscriptionItemDto) items!: SubscriptionItemDto[];
}
