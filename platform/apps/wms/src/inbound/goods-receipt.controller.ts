// 입고 Draft 생성·조회·확정 API를 operator 역할로 제공한다.
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/wms-auth.guard";
import { CreateGoodsReceiptDto } from "./dto/goods-receipt.dto";
import { GoodsReceiptService } from "./goods-receipt.service";

@Controller("goods-receipts")
export class GoodsReceiptController {
  constructor(private readonly receipts: GoodsReceiptService) {}
  @Post() create(@Body() dto: CreateGoodsReceiptDto, @Req() req: AuthenticatedRequest) { return this.receipts.create(dto, req.claims?.companyCode, req.claims?.sub ?? "dual-mode"); }
  @Get(":id") get(@Param("id", new ParseUUIDPipe()) id: string, @Req() req: AuthenticatedRequest) { return this.receipts.get(id, req.claims?.companyCode); }
  @Post(":id/confirm") confirm(@Param("id", new ParseUUIDPipe()) id: string, @Req() req: AuthenticatedRequest) { return this.receipts.confirm(id, req.claims?.companyCode, req.claims?.sub ?? "dual-mode"); }
}
