// 저장 리포트와 정기 발행(DEC-QMS-WEB-057-4). 조건을 저장하고, 수동 실행·일/주 정기 실행 결과(CSV)를 이력으로 보관한다.
// ponytail: 정기 실행은 서버 로컬 날짜·알림 일일 요약 시각(NOTIFY_DIGEST_HOUR) 이후 첫 폴링에서 한 번(unique 키로 중복 방지), 실행 이력은 리포트당 최근 30건만 둔다. 업그레이드 경로: 사용자별 발행 시각·보관 기간 설정.
import { ConflictException, Injectable, Logger, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService } from "../common/platform";
import { enabledChannels, loadNotifyConfig } from "../notification/notification.channels";
import { baseUrl, buildKpiReport, KPI_REPORT_EVENT, kpiReportKey, sanitizeError, subscriptionAllows } from "../notification/notification.policy";
import { PrismaService } from "../prisma/prisma";
import type { CreateKpiReportDto } from "./kpi.dto";
import { dashboardCsv, REPORT_KEEP_RUNS, REPORT_MAX_ACTIVE, reportRange, scheduleDue, trendCsv } from "./kpi.policy";
import { KpiService } from "./kpi.service";

const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const runMeta = { id: true, reportId: true, trigger: true, scheduledFor: true, fromDate: true, toDate: true, bytes: true, createdAt: true } as const;

@Injectable()
export class KpiReportService {
  private readonly logger = new Logger(KpiReportService.name);
  private readonly config = loadNotifyConfig();
  private running = false;
  constructor(private readonly prisma: PrismaService, private readonly kpi: KpiService, private readonly platform: PlatformService) {}

  get pollMs() { return this.config.pollMs; }

  async create(actor: ActorContext, dto: CreateKpiReportDto) {
    if (dto.report !== "TREND" && dto.granularity) throw new UnprocessableEntityException("granularity applies to TREND reports only");
    if ((await this.prisma.kpiReport.count({ where: { companyCode: actor.companyCode, status: "ACTIVE" } })) >= REPORT_MAX_ACTIVE) throw new ConflictException(`At most ${REPORT_MAX_ACTIVE} active reports per company`);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.kpiReport.create({ data: { id: uuidv7(), companyCode: actor.companyCode, name: dto.name.trim(), report: dto.report, granularity: dto.granularity ?? "WEEK", windowDays: dto.windowDays, productId: dto.productId, workCenter: dto.workCenter, schedule: dto.schedule, status: "ACTIVE", createdBy: actor.actorId } });
      await this.platform.audit(actor, "CREATE", "KpiReport", row.id, undefined, tx, { after: { name: row.name, report: row.report, windowDays: row.windowDays, schedule: row.schedule } });
      return row;
    });
  }

  list(actor: ActorContext) {
    return this.prisma.kpiReport.findMany({ where: { companyCode: actor.companyCode }, orderBy: { createdAt: "desc" }, take: 200 });
  }

  private async load(actor: ActorContext, id: string) {
    const row = await this.prisma.kpiReport.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("KPI report not found");
    return row;
  }

  async archive(actor: ActorContext, id: string) {
    const before = await this.load(actor, id);
    if (before.status === "ARCHIVED") return before; // 멱등
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.kpiReport.update({ where: { id }, data: { status: "ARCHIVED" } });
      await this.platform.audit(actor, "ARCHIVE", "KpiReport", id, undefined, tx, { before: { status: before.status }, after: { status: "ARCHIVED" } });
      return row;
    });
  }

  async run(actor: ActorContext, id: string) {
    const report = await this.load(actor, id);
    if (report.status !== "ACTIVE") throw new ConflictException("An archived report cannot be run");
    const run = await this.generate(report, "MANUAL", null);
    await this.platform.audit(actor, "RUN", "KpiReport", id, undefined, this.prisma, { after: { runId: run!.id } });
    return run;
  }

  async runs(actor: ActorContext, id: string) {
    await this.load(actor, id);
    return this.prisma.kpiReportRun.findMany({ where: { reportId: id }, orderBy: { createdAt: "desc" }, take: REPORT_KEEP_RUNS, select: runMeta });
  }

  async runCsv(actor: ActorContext, id: string, runId: string) {
    await this.load(actor, id);
    const run = await this.prisma.kpiReportRun.findFirst({ where: { id: runId, reportId: id }, select: { csv: true, toDate: true } });
    if (!run) throw new NotFoundException("KPI report run not found");
    return run;
  }

  // 같은 리포트·같은 예약일(scheduledFor)은 한 번만 만든다(unique 충돌이면 null). 수동 실행은 scheduledFor가 없어 제한이 없다.
  private async generate(report: { id: string; companyCode: string; name: string; report: string; granularity: string; windowDays: number; productId: string | null; workCenter: string | null }, trigger: "MANUAL" | "SCHEDULED", scheduledFor: string | null) {
    const system: ActorContext = { actorId: "system:kpi-report", companyCode: report.companyCode, roles: [] };
    const r = reportRange(report.windowDays, new Date());
    const q = { from: r.from, to: r.to, productId: report.productId ?? undefined, workCenter: report.workCenter ?? undefined };
    const csv = report.report === "TREND" ? trendCsv(await this.kpi.trend(system, { ...q, granularity: report.granularity })) : dashboardCsv(await this.kpi.dashboard(system, q));
    let run;
    try {
      run = await this.prisma.kpiReportRun.create({ data: { id: uuidv7(), reportId: report.id, companyCode: report.companyCode, trigger, scheduledFor, fromDate: r.from, toDate: r.to, csv, bytes: Buffer.byteLength(csv) }, select: runMeta });
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
    const old = await this.prisma.kpiReportRun.findMany({ where: { reportId: report.id }, orderBy: { createdAt: "desc" }, skip: REPORT_KEEP_RUNS, select: { id: true } });
    if (old.length) await this.prisma.kpiReportRun.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
    return run;
  }

  // 정기 발행 스캔. 다이제스트 시각 이후 첫 폴링에서 오늘 도래한 리포트를 만들고, 알림 구독(옵트인)을 켠 채널로 알린다.
  async tick(now = new Date()): Promise<void> {
    if (this.running || now.getHours() < this.config.digestHour) return;
    this.running = true;
    try {
      const date = localDate(now);
      const reports = await this.prisma.kpiReport.findMany({ where: { status: "ACTIVE", schedule: { in: ["DAILY", "WEEKLY"] }, runs: { none: { scheduledFor: date } } }, take: 200 });
      const channels = enabledChannels(this.config);
      for (const report of reports) {
        if (!scheduleDue(report.schedule, now)) continue;
        try {
          const run = await this.generate(report, "SCHEDULED", date);
          if (!run) continue;
          const subs = await this.prisma.notificationSubscription.findMany({ where: { companyCode: report.companyCode }, select: { eventType: true, channel: true, enabled: true } });
          const allowed = channels.filter((channel) => subscriptionAllows(subs, KPI_REPORT_EVENT, channel));
          if (allowed.length) await this.prisma.notificationDelivery.createMany({ data: allowed.map((channel) => ({ id: uuidv7(), companyCode: report.companyCode, key: kpiReportKey(run.id), eventType: KPI_REPORT_EVENT, channel, nextAttemptAt: now, message: buildKpiReport(report.name, run.fromDate, run.toDate, report.id, run.id, baseUrl()) })), skipDuplicates: true });
        } catch (error) {
          this.logger.error(`KPI report ${report.id} failed: ${sanitizeError(error)}`);
        }
      }
    } catch (error) {
      this.logger.error(`KPI report tick failed: ${sanitizeError(error)}`);
    } finally { this.running = false; }
  }
}
