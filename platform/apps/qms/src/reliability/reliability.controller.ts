// P12 제품 신뢰성 보증 API 엔드포인트를 노출한다.
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { CreateReliabilityPlanDto, RecordReliabilityRunDto } from "./reliability.dto";
import { ReliabilityService } from "./reliability.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

@Controller()
export class ReliabilityController {
  constructor(private readonly reliability: ReliabilityService) {}

  @Get("reliability-plans") @RequireQmsRole(...READERS)
  listPlans(@Req() r: AuthenticatedRequest, @Query("status") status?: string) { return this.reliability.listPlans(actorContext(r), status); }

  @Get("reliability-plans/due") @RequireQmsRole(...READERS)
  listDue(@Req() r: AuthenticatedRequest, @Query("withinDays") days?: string) { return this.reliability.listDuePlans(actorContext(r), days ? Number(days) : 14); }

  @Post("reliability-plans") @RequireQmsRole("qms:engineer")
  createPlan(@Req() r: AuthenticatedRequest, @Body() dto: CreateReliabilityPlanDto) { return this.reliability.createPlan(actorContext(r), dto); }

  @Post("reliability-plans/:id/runs") @RequireQmsRole("qms:engineer", "qms:inspector")
  recordRun(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() dto: RecordReliabilityRunDto) { return this.reliability.recordRun(actorContext(r), id, dto); }

  @Get("reliability-runs/pareto") @RequireQmsRole(...READERS)
  pareto(@Req() r: AuthenticatedRequest) { return this.reliability.pareto(actorContext(r)); }
}
