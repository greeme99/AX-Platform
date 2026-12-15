// 설비 보전(DEC-QMS-WEB-053) Operation을 서비스에 연결한다. 변경은 qms:engineer, 열람은 READERS.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { AssetQueryDto, AssetStatusDto, BreakdownQueryDto, KpiQueryDto, RepairedDto, ReportBreakdownDto, VerifyBreakdownDto, CancelOrderDto, CompleteOrderDto, CreateAssetDto, CreatePlanDto, OrderQueryDto, PlanQueryDto, UpdateAssetDto } from "./maintenance.dto";
import { MaintenanceService } from "./maintenance.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

@Controller()
export class MaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}

  @Get("maintenance-assets") @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: AssetQueryDto) { return this.maintenance.list(actorContext(r), q); }
  @Post("maintenance-assets") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateAssetDto) { return this.maintenance.create(actorContext(r), d); }
  @Get("maintenance-assets/:id") @RequireQmsRole(...READERS) get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.maintenance.detail(actorContext(r), id); }
  @Patch("maintenance-assets/:id") @RequireQmsRole("qms:engineer") update(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: UpdateAssetDto) { return this.maintenance.update(actorContext(r), id, v, d); }
  @Post("maintenance-assets/:id/status") @RequireQmsRole("qms:engineer") status(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: AssetStatusDto) { return this.maintenance.changeStatus(actorContext(r), id, v, d); }

  @Get("maintenance-plans") @RequireQmsRole(...READERS) plans(@Req() r: AuthenticatedRequest, @Query() q: PlanQueryDto) { return this.maintenance.listPlans(actorContext(r), q); }
  @Post("maintenance-plans") @RequireQmsRole("qms:engineer") createPlan(@Req() r: AuthenticatedRequest, @Body() d: CreatePlanDto) { return this.maintenance.createPlan(actorContext(r), d); }
  @Post("maintenance-plans/:id/deactivate") @RequireQmsRole("qms:engineer") deactivate(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.maintenance.deactivatePlan(actorContext(r), id, v); }
  @Post("maintenance-plans/:id/orders") @RequireQmsRole("qms:engineer") issue(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.maintenance.issueOrder(actorContext(r), id, v); }
  @Get("maintenance-orders") @RequireQmsRole(...READERS) orders(@Req() r: AuthenticatedRequest, @Query() q: OrderQueryDto) { return this.maintenance.listOrders(actorContext(r), q); }
  @Get("maintenance-orders/:id") @RequireQmsRole(...READERS) order(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.maintenance.getOrder(actorContext(r), id); }
  @Post("maintenance-orders/:id/start") @RequireQmsRole("qms:engineer") start(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.maintenance.startOrder(actorContext(r), id, v); }
  @Post("maintenance-orders/:id/complete") @RequireQmsRole("qms:engineer") complete(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: CompleteOrderDto) { return this.maintenance.completeOrder(actorContext(r), id, v, d); }
  @Post("maintenance-orders/:id/cancel") @RequireQmsRole("qms:engineer") cancel(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: CancelOrderDto) { return this.maintenance.cancelOrder(actorContext(r), id, v, d); }

  @Get("maintenance-breakdowns") @RequireQmsRole(...READERS) breakdowns(@Req() r: AuthenticatedRequest, @Query() q: BreakdownQueryDto) { return this.maintenance.listBreakdowns(actorContext(r), q); }
  @Post("maintenance-breakdowns") @RequireQmsRole("qms:engineer") report(@Req() r: AuthenticatedRequest, @Body() d: ReportBreakdownDto) { return this.maintenance.reportBreakdown(actorContext(r), d); }
  @Get("maintenance-breakdowns/:id") @RequireQmsRole(...READERS) breakdown(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.maintenance.getBreakdown(actorContext(r), id); }
  @Post("maintenance-breakdowns/:id/start-repair") @RequireQmsRole("qms:engineer") startRepair(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.maintenance.startRepair(actorContext(r), id, v); }
  @Post("maintenance-breakdowns/:id/repaired") @RequireQmsRole("qms:engineer") repaired(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: RepairedDto) { return this.maintenance.repaired(actorContext(r), id, v, d); }
  @Post("maintenance-breakdowns/:id/verify") @RequireQmsRole("qms:reviewer", "qms:approver") verifyBd(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: VerifyBreakdownDto) { return this.maintenance.verifyBreakdown(actorContext(r), id, v, d); }
  @Post("maintenance-breakdowns/:id/cancel") @RequireQmsRole("qms:engineer") cancelBd(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: CancelOrderDto) { return this.maintenance.cancelBreakdown(actorContext(r), id, v, d); }

  @Get("maintenance-kpi") @RequireQmsRole(...READERS) kpi(@Req() r: AuthenticatedRequest, @Query() q: KpiQueryDto) { return this.maintenance.kpi(actorContext(r), q); }
}
