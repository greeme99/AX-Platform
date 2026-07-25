// 승인된 OutboundOrder 조회 계약을 OIDC 회사 경계로 제공한다.
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/wms-auth.guard";
import { ListOutboundOrdersQuery } from "./dto/list-outbound-orders.query";
import { OutboundService } from "./outbound.service";
import { AllocationService } from "./allocation.service";
import { AllocateOutboundDto } from "./dto/allocate-outbound.dto";
import { ConfirmGoodsIssueDto, ConfirmPickDto } from "./dto/fulfillment.dto";
import { FulfillmentService } from "./fulfillment.service";

@Controller("outbound-orders")
export class OutboundController {
  constructor(private readonly outbound: OutboundService, private readonly allocation: AllocationService, private readonly fulfillment: FulfillmentService) {}

  @Get()
  list(@Req() request: AuthenticatedRequest, @Query() query: ListOutboundOrdersQuery) {
    return this.outbound.list(request.claims?.companyCode, query);
  }

  @Get(":id")
  get(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.outbound.get(id, request.claims?.companyCode);
  }

  @Post(":id/allocate")
  allocate(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string, @Body() dto: AllocateOutboundDto) {
    return this.allocation.allocate(id, dto, request.claims?.companyCode, request.claims?.sub ?? "dual-mode");
  }

  @Post(":id/picks")
  pick(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string, @Body() dto: ConfirmPickDto) {
    return this.fulfillment.confirmPick(id, dto, request.claims?.companyCode, request.claims?.sub ?? "dual-mode");
  }

  @Post(":id/goods-issues")
  issue(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string, @Body() dto: ConfirmGoodsIssueDto) {
    return this.fulfillment.confirmGoodsIssue(id, dto, request.claims?.companyCode, request.claims?.sub ?? "dual-mode");
  }
}
