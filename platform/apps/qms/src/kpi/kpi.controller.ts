// 통합 KPI 대시보드 조회(DEC-QMS-WEB-057-1). 열람 역할(검사원 제외).
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { CreateKpiReportDto, KpiDashboardQueryDto, KpiExportQueryDto, KpiTrendQueryDto } from "./kpi.dto";
import { KpiReportService } from "./kpi.report.service";
import { dashboardCsv, trendCsv } from "./kpi.policy";
import { KpiService } from "./kpi.service";

const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

const WRITERS = ["qms:engineer", "qms:approver"] as const;
const uuid = new ParseUUIDPipe();

@Controller("kpi")
export class KpiController {
  constructor(private readonly kpi: KpiService, private readonly reports: KpiReportService) {}
  // DEC-QMS-WEB-057-4. 저장 리포트(조건 저장·수동 실행·정기 발행 이력).
  @Post("reports") @RequireQmsRole(...WRITERS) createReport(@Req() r: AuthenticatedRequest, @Body() d: CreateKpiReportDto) { return this.reports.create(actorContext(r), d); }
  @Get("reports") @RequireQmsRole(...READERS) listReports(@Req() r: AuthenticatedRequest) { return this.reports.list(actorContext(r)); }
  @Post("reports/:id/archive") @RequireQmsRole(...WRITERS) archiveReport(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.reports.archive(actorContext(r), id); }
  @Post("reports/:id/run") @RequireQmsRole(...WRITERS) runReport(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.reports.run(actorContext(r), id); }
  @Get("reports/:id/runs") @RequireQmsRole(...READERS) listRuns(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.reports.runs(actorContext(r), id); }
  @Get("reports/:id/runs/:runId/csv") @RequireQmsRole(...READERS) async runCsv(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Param("runId", uuid) runId: string, @Res({ passthrough: true }) res: Response) {
    const run = await this.reports.runCsv(actorContext(r), id, runId);
    res.type("text/csv; charset=utf-8").setHeader("Content-Disposition", `attachment; filename="kpi-report-${run.toDate}.csv"`);
    return run.csv;
  }
  @Get("export") @RequireQmsRole(...READERS) async export(@Req() r: AuthenticatedRequest, @Query() q: KpiExportQueryDto, @Res({ passthrough: true }) res: Response) {
    const a = actorContext(r);
    const body = q.report === "TREND" ? trendCsv(await this.kpi.trend(a, q)) : dashboardCsv(await this.kpi.dashboard(a, q));
    res.type("text/csv; charset=utf-8").setHeader("Content-Disposition", `attachment; filename="kpi-${q.report.toLowerCase()}.csv"`);
    return body;
  }
  @Get("trend") @RequireQmsRole(...READERS) trend(@Req() r: AuthenticatedRequest, @Query() q: KpiTrendQueryDto) { return this.kpi.trend(actorContext(r), q); }
  @Get("dashboard") @RequireQmsRole(...READERS) dashboard(@Req() r: AuthenticatedRequest, @Query() q: KpiDashboardQueryDto) { return this.kpi.dashboard(actorContext(r), q); }
}
