// Outbound 목록 조회 필터를 계약과 동일하게 검증한다.
import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import { OUTBOUND_STATUSES, type OutboundStatus } from "../shipment-instruction-policy";

export class ListOutboundOrdersQuery {
  @IsOptional()
  @IsIn(OUTBOUND_STATUSES)
  status?: OutboundStatus;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  shipmentInstructionNo?: string;
}
