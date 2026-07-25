// Warehouse·Location·Stock API를 WMS 역할과 회사 범위로 노출한다.
import { Body, Controller, Get, Headers, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/wms-auth.guard";
import { RequireRole } from "../auth/require-role.decorator";
import { CreateLocationDto, CreateWarehouseDto, ListLocationsQuery, ListStockQuery, StockSnapshotQuery } from "./dto/inventory.dto";
import { InventoryService } from "./inventory.service";

@Controller()
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}
  @Get("warehouses") listWarehouses(@Req() req: AuthenticatedRequest) { return this.inventory.listWarehouses(req.claims?.companyCode); }
  @Post("warehouses") @RequireRole("admin") createWarehouse(@Body() dto: CreateWarehouseDto, @Req() req: AuthenticatedRequest) { return this.inventory.createWarehouse(dto, req.claims?.companyCode, req.claims?.sub ?? "dual-mode"); }
  @Get("locations") listLocations(@Query() q: ListLocationsQuery, @Req() req: AuthenticatedRequest) { return this.inventory.listLocations(req.claims?.companyCode, q); }
  @Post("locations") @RequireRole("admin") createLocation(@Body() dto: CreateLocationDto, @Req() req: AuthenticatedRequest) { return this.inventory.createLocation(dto, req.claims?.companyCode, req.claims?.sub ?? "dual-mode"); }
  @Get("stock") listStock(@Query() q: ListStockQuery, @Req() req: AuthenticatedRequest) { return this.inventory.listStock(req.claims?.companyCode, q); }
  @Get("stock/snapshot") getStockSnapshot(@Query() q: StockSnapshotQuery, @Headers("x-trace-id") traceId: string | undefined, @Req() req: AuthenticatedRequest) { return this.inventory.getStockSnapshot(req.claims?.companyCode, q, traceId); }
}
