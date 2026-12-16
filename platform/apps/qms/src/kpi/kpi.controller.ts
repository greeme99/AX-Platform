// 통합 KPI 대시보드 조회(DEC-QMS-WEB-057-1). 열람 역할(검사원 제외).
import { Controller, Get, Query, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { KpiDashboardQueryDto, KpiExportQueryDto, KpiTrendQueryDto } from "./kpi.dto";
import { dashboardCsv, trendCsv } from "./kpi.policy";
import { KpiService } from "./kpi.service";

const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

@Controller("kpi")
export class KpiController {
  constructor(private readonly kpi: KpiService) {}
  @Get("export") @RequireQmsRole(...READERS) async export(@Req() r: AuthenticatedRequest, @Query() q: KpiExportQueryDto, @Res({ passthrough: true }) res: Response) {
    const a = actorContext(r);
    const body = q.report === "TREND" ? trendCsv(await this.kpi.trend(a, q)) : dashboardCsv(await this.kpi.dashboard(a, q));
    res.type("text/csv; charset=utf-8").setHeader("Content-Disposition", `attachment; filename="kpi-${q.report.toLowerCase()}.csv"`);
    return body;
  }
  @Get("trend") @RequireQmsRole(...READERS) trend(@Req() r: AuthenticatedRequest, @Query() q: KpiTrendQueryDto) { return this.kpi.trend(actorContext(r), q); }
  @Get("dashboard") @RequireQmsRole(...READERS) dashboard(@Req() r: AuthenticatedRequest, @Query() q: KpiDashboardQueryDto) { return this.kpi.dashboard(actorContext(r), q); }
}
