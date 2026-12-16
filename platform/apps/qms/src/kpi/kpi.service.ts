// 통합 KPI 대시보드(DEC-QMS-WEB-057-1). 품질·부적합·CAPA·품질비용·교육·설비 KPI를 기간 한 번에 모은다. 읽기 전용.
// ponytail: Lot 완료 시각 컬럼이 없어 updatedAt을 쓴다(완료 뒤 수정되지 않는 전제), 업그레이드 경로: completedAt 컬럼.
// ponytail: 제품·작업장 필터는 검사 Lot과 그에 연결된 부적합에만 적용하고 Lot 5,000건까지 본다, 나머지 구간은 회사 전체.
import { Injectable } from "@nestjs/common";
import type { ActorContext } from "../auth/qms-auth";
import { CopqService } from "../copq/copq.service";
import { MaintenanceService } from "../maintenance/maintenance.service";
import { PrismaService } from "../prisma/prisma";
import { countTrainingIssues } from "../training/training.service";
import type { KpiDashboardQueryDto } from "./kpi.dto";
import { kpiRange, lotKpi, monthOf } from "./kpi.policy";

const LOT_LIMIT = 5000;
const zero = { PASS: 0, FAIL: 0, CONDITIONAL_ACCEPT: 0, PENDING: 0 };

@Injectable()
export class KpiService {
  constructor(private readonly prisma: PrismaService, private readonly copq: CopqService, private readonly maintenance: MaintenanceService) {}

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
