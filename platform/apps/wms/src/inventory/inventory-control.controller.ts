// Cycle Count와 Supervisor 재고조정 API를 회사 범위 안에서 노출한다.
import { Body, Controller, HttpCode, Param, Post, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/wms-auth.guard";
import { RequireRole } from "../auth/require-role.decorator";
import { CreateCycleCountDto, CreateStockAdjustmentDto } from "./dto/inventory-control.dto";
import { InventoryControlService } from "./inventory-control.service";

@Controller()
export class InventoryControlController {
  constructor(private readonly control: InventoryControlService) {}

  @Post("cycle-counts")
  createCycleCount(@Body() dto: CreateCycleCountDto, @Req() req: AuthenticatedRequest) {
    return this.control.createCycleCount(dto, req.claims?.companyCode, req.claims?.sub ?? "dual-mode");
  }

  @Post("cycle-counts/:id/approve")
  @HttpCode(200)
  @RequireRole("supervisor")
  approveCycleCount(@Param("id") id: string, @Req() req: AuthenticatedRequest) {
    return this.control.approveCycleCount(id, req.claims?.companyCode, req.claims?.sub ?? "dual-mode");
  }

  @Post("adjustments")
  @RequireRole("supervisor")
  createAdjustment(@Body() dto: CreateStockAdjustmentDto, @Req() req: AuthenticatedRequest) {
    return this.control.createAdjustment(dto, req.claims?.companyCode, req.claims?.sub ?? "dual-mode");
  }
}
