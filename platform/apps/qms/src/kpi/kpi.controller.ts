// 통합 KPI 대시보드 조회(DEC-QMS-WEB-057-1). 열람 역할(검사원 제외).
import { Controller, Get, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { KpiDashboardQueryDto, KpiTrendQueryDto } from "./kpi.dto";
import { KpiService } from "./kpi.service";

const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

@Controller("kpi")
export class KpiController {
  constructor(private readonly kpi: KpiService) {}
  @Get("trend") @RequireQmsRole(...READERS) trend(@Req() r: AuthenticatedRequest, @Query() q: KpiTrendQueryDto) { return this.kpi.trend(actorContext(r), q); }
  @Get("dashboard") @RequireQmsRole(...READERS) dashboard(@Req() r: AuthenticatedRequest, @Query() q: KpiDashboardQueryDto) { return this.kpi.dashboard(actorContext(r), q); }
}
