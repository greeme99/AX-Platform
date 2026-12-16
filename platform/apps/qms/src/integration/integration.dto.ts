import { Type } from "class-transformer";
import { IsDateString, IsIn, IsInt, IsObject, IsOptional, Matches, Max, Min } from "class-validator";
import { EXTERNAL_ID, INBOUND_EVENT_TYPES, INBOUND_SOURCES, INBOUND_STATUSES } from "./integration.policy";

export class InboundEventDto {
  @IsIn(INBOUND_SOURCES) source!: string;
  @IsIn(INBOUND_EVENT_TYPES) eventType!: string;
  @Matches(EXTERNAL_ID) externalId!: string; // 발신 시스템의 이벤트 고유 번호(멱등 키)
  @IsDateString() occurredAt!: string;
  @IsObject() payload!: Record<string, unknown>;
}

export class InboundQueryDto {
  @IsOptional() @IsIn(INBOUND_STATUSES) status?: string;
  @IsOptional() @IsIn(INBOUND_SOURCES) source?: string;
  @IsOptional() @IsIn(INBOUND_EVENT_TYPES) eventType?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}
