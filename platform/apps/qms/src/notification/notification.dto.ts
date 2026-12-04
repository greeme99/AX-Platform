// 알림 이력 조회 쿼리의 신뢰 경계 입력을 검증한다(P10).
import { IsIn, IsOptional } from "class-validator";
import { CHANNELS, STATUSES } from "./notification.policy";

export class DeliveryQueryDto {
  @IsOptional() @IsIn(STATUSES) status?: string;
  @IsOptional() @IsIn(CHANNELS) channel?: string;
}
