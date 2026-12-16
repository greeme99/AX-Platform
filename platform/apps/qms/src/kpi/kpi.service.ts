// 통합 KPI 대시보드(DEC-QMS-WEB-057-1). 품질·부적합·CAPA·품질비용·교육·설비 KPI를 기간 한 번에 모은다. 읽기 전용.
// ponytail: Lot 완료 시각 컬럼이 없어 updatedAt을 쓴다(완료 뒤 수정되지 않는 전제), 업그레이드 경로: completedAt 컬럼.
// ponytail: 제품·작업장 필터는 검사 Lot과 그에 연결된 부적합에만 적용하고 Lot 5,000건까지 본다, 나머지 구간은 회사 전체.
import { Injectable, UnprocessableEntityException } from "@nestjs/common";
import type { ActorContext } from "../auth/qms-auth";
import { CopqService } from "../copq/copq.service";
import { MaintenanceService } from "../maintenance/maintenance.service";
import { PrismaService } from "../prisma/prisma";
import { countTrainingIssues } from "../training/training.service";
import type { KpiDashboardQueryDto, KpiTrendQueryDto } from "./kpi.dto";
import { diff, type Granularity, inRange, kpiRange, lotKpi, monthOf, TREND_ROW_LIMIT, trendBuckets } from "./kpi.policy";

const LOT_LIMIT = 5000;
const zero = { PASS: 0, FAIL: 0, CONDITIONAL_ACCEPT: 0, PENDING: 0 };

@Injectable()
export class KpiService {
  constructor(private readonly prisma: PrismaService, private readonly copq: CopqService, private readonly maintenance: MaintenanceService) {}

  // DEC-QMS-WEB-057-2. 추이: 주·월 구간별 검사·부적합·CAPA(품질비용은 월 구간만)와 직전 같은 길이 기간 대비 증감. 행을 한 번 읽어 JS로 나눈다.
  async trend(actor: ActorContext, q: KpiTrendQueryDto) {
    const r = kpiRange(q.from, q.to, new Date());
    const g = (q.granularity ?? "WEEK") as Granularity;
    const company = actor.companyCode;
    const prevFrom = new Date(r.from.getTime() - (r.end.getTime() - r.from.getTime()));
    const all = { gte: prevFrom, lt: r.end };
    const lotFilter = { ...(q.productId ? { productId: q.productId } : {}), ...(q.workCenter ? { workCenter: q.workCenter } : {}) };
    let ncrScope: Record<string, unknown> = {};
    if (Object.keys(lotFilter).length) {
      const lots = await this.prisma.inspectionLot.findMany({ where: { companyCode: company, ...lotFilter }, select: { id: true }, take: LOT_LIMIT });
      ncrScope = { inspectionLotId: { in: lots.map((l) => l.id) } };
    }
    const [lots, ncrs, capas] = await Promise.all([
      this.prisma.inspectionLot.findMany({ where: { companyCode: company, status: "COMPLETED", updatedAt: all, ...lotFilter }, select: { updatedAt: true, decision: true }, take: TREND_ROW_LIMIT + 1 }),
      this.prisma.nonconformance.findMany({ where: { companyCode: company, createdAt: all, ...ncrScope }, select: { createdAt: true }, take: TREND_ROW_LIMIT + 1 }),
      this.prisma.capa.findMany({ where: { companyCode: company, OR: [{ createdAt: all }, { status: "CLOSED", updatedAt: all }] }, select: { createdAt: true, updatedAt: true, status: true }, take: TREND_ROW_LIMIT + 1 }),
    ]);
    if (lots.length > TREND_ROW_LIMIT || ncrs.length > TREND_ROW_LIMIT || capas.length > TREND_ROW_LIMIT) throw new UnprocessableEntityException("Too many records for a trend; narrow the range or add a filter");
    const summarize = (from: Date, end: Date) => {
      const counts = { ...zero };
      for (const l of lots) if (inRange(l.updatedAt, from, end)) counts[l.decision as keyof typeof zero]++;
      return {
        inspection: lotKpi(counts),
        nonconformance: { raised: ncrs.filter((n) => inRange(n.createdAt, from, end)).length },
        capa: { opened: capas.filter((c) => inRange(c.createdAt, from, end)).length, closed: capas.filter((c) => c.status === "CLOSED" && inRange(c.updatedAt, from, end)).length },
      };
    };
    // 품질비용은 월 단위라 월 구간에만 붙인다(주 구간은 null).
    const copqByMonth = new Map<string, number>();
    if (g === "MONTH") for (const m of (await this.copq.summary(actor, { from: monthOf(r.from), to: monthOf(new Date(r.end.getTime() - 1)) })).months) copqByMonth.set(m.period, m.total);
    const buckets = trendBuckets(r.from, r.end, g).map((b) => ({ label: b.label, from: b.start.toISOString().slice(0, 10), to: new Date(b.end.getTime() - 86_400_000).toISOString().slice(0, 10), ...summarize(b.start, b.end), copqTotal: g === "MONTH" ? copqByMonth.get(b.label) ?? 0 : null }));
    const current = summarize(r.from, r.end);
    const previous = summarize(prevFrom, r.from);
    return {
      from: r.fromText, to: r.toText, granularity: g, filters: { productId: q.productId ?? null, workCenter: q.workCenter ?? null }, buckets, current,
      previous: { from: prevFrom.toISOString().slice(0, 10), to: new Date(r.from.getTime() - 86_400_000).toISOString().slice(0, 10), ...previous },
      delta: {
        fpy: diff(current.inspection.fpy, previous.inspection.fpy), rejectRate: diff(current.inspection.rejectRate, previous.inspection.rejectRate), completed: current.inspection.completed - previous.inspection.completed,
        ncrRaised: current.nonconformance.raised - previous.nonconformance.raised, capaOpened: current.capa.opened - previous.capa.opened, capaClosed: current.capa.closed - previous.capa.closed,
      },
    };
  }

  async dashboard(actor: ActorContext, q: KpiDashboardQueryDto) {
    const now = new Date();
    const r = kpiRange(q.from, q.to, now);
    const company = actor.companyCode;
    const lotFilter = { ...(q.productId ? { productId: q.productId } : {}), ...(q.workCenter ? { workCenter: q.workCenter } : {}) };
    const filtered = Object.keys(lotFilter).length > 0;
    const inPeriod = { gte: r.from, lt: r.end };

    const lotGroups = await this.prisma.inspectionLot.groupBy({ by: ["decision"], where: { companyCode: company, status: "COMPLETED", updatedAt: inPeriod, ...lotFilter }, _count: { _all: true } });
    const counts = { ...zero };
    for (const g of lotGroups) counts[g.decision as keyof typeof zero] = g._count._all;

    let ncrWhere: Record<string, unknown> = { companyCode: company, createdAt: inPeriod };
    if (filtered) {
      const lots = await this.prisma.inspectionLot.findMany({ where: { companyCode: company, ...lotFilter }, select: { id: true }, take: LOT_LIMIT });
      ncrWhere = { ...ncrWhere, inspectionLotId: { in: lots.map((l) => l.id) } };
    }
    const [ncrBySeverity, ncrOpen] = await Promise.all([
      this.prisma.nonconformance.groupBy({ by: ["severity"], where: ncrWhere, _count: { _all: true } }),
      this.prisma.nonconformance.count({ where: { ...ncrWhere, status: { not: "CLOSED" } } }),
    ]);
    const bySeverity = Object.fromEntries(["MINOR", "MAJOR", "CRITICAL"].map((s) => [s, ncrBySeverity.find((g) => g.severity === s)?._count._all ?? 0])) as Record<"MINOR" | "MAJOR" | "CRITICAL", number>;

    const today = new Date(now.toISOString().slice(0, 10));
    const [opened, closed, openNow, actionsOverdue] = await Promise.all([
      this.prisma.capa.count({ where: { companyCode: company, createdAt: inPeriod } }),
      this.prisma.capa.count({ where: { companyCode: company, status: "CLOSED", updatedAt: inPeriod } }),
      this.prisma.capa.count({ where: { companyCode: company, status: { not: "CLOSED" } } }),
      this.prisma.capaAction.count({ where: { capa: { companyCode: company }, status: { in: ["OPEN", "IN_PROGRESS"] }, dueDate: { lt: today } } }),
    ]);

    // 품질비용은 월 단위라 기간이 걸친 달 전체를 합친다.
    const copqMonths = (await this.copq.summary(actor, { from: monthOf(r.from), to: monthOf(new Date(r.end.getTime() - 1)) })).months;
    const sum = (k: "prevention" | "appraisal" | "internalFailure" | "externalFailure" | "total") => Math.round(copqMonths.reduce((s, m) => s + m[k], 0) * 100) / 100;

    const trainingIssues = await countTrainingIssues(this.prisma, company, now);
    const mk = await this.maintenance.kpi(actor, { from: r.fromText, to: r.toText });

    return {
      from: r.fromText, to: r.toText, filters: { productId: q.productId ?? null, workCenter: q.workCenter ?? null },
      inspection: lotKpi(counts),
      nonconformance: { raised: ncrBySeverity.reduce((s, g) => s + g._count._all, 0), bySeverity, open: ncrOpen },
      capa: { opened, closed, openNow, actionsOverdue },
      copq: { fromMonth: copqMonths[0]?.period ?? null, toMonth: copqMonths[copqMonths.length - 1]?.period ?? null, prevention: sum("prevention"), appraisal: sum("appraisal"), internalFailure: sum("internalFailure"), externalFailure: sum("externalFailure"), total: sum("total") },
      training: { issues: trainingIssues },
      maintenance: { availabilityPct: mk.total.availabilityPct, failures: mk.total.failures, downtimeMinutes: mk.total.downtimeMinutes, mtbfMinutes: mk.total.mtbfMinutes, mttrMinutes: mk.total.mttrMinutes },
    };
  }
}
