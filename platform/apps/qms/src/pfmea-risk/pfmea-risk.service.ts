// PFMEA 행별 RPN·위험 판정과 관리계획 연결 현황을 읽기 전용으로 계산한다(DEC-QMS-WEB-054-1).
import { Injectable, NotFoundException } from "@nestjs/common";
import type { ActorContext } from "../auth/qms-auth";
import { PrismaService } from "../prisma/prisma";
import { actionPriority } from "../qualityplan/qualityplan.policy";
import type { RiskQueryDto } from "./pfmea-risk.dto";
import { riskReason, rpnOf, RPN_DEFAULT_THRESHOLD, SEVERITY_CRITICAL } from "./pfmea-risk.policy";

interface Row { rowId: string; processStep: string; failureMode: string; severity: number; occurrence: number; detection: number; recommendedAction?: string }

@Injectable()
export class PfmeaRiskService {
  constructor(private readonly prisma: PrismaService) {}

  async risk(actor: ActorContext, id: string, q: RiskQueryDto) {
    const threshold = q.threshold ?? RPN_DEFAULT_THRESHOLD;
    const pfmea = await this.prisma.pfmea.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!pfmea) throw new NotFoundException("PFMEA not found");
    const plans = await this.prisma.controlPlan.findMany({ where: { companyCode: actor.companyCode, pfmeaId: id, status: "ACTIVE" }, select: { items: true } });
    const linked = new Map<string, number>();
    for (const plan of plans) for (const item of plan.items as unknown as { pfmeaRowId?: string }[]) if (item.pfmeaRowId) linked.set(item.pfmeaRowId, (linked.get(item.pfmeaRowId) ?? 0) + 1);
    const rows = (pfmea.items as unknown as Row[]).map((r) => {
      const rpn = rpnOf(r.severity, r.occurrence, r.detection);
      const reason = riskReason(r.severity, rpn, threshold);
      return { rowId: r.rowId, processStep: r.processStep, failureMode: r.failureMode, severity: r.severity, occurrence: r.occurrence, detection: r.detection, rpn, ap: actionPriority(r.severity, r.occurrence, r.detection), actionRequired: reason !== null, reason, hasRecommendedAction: !!r.recommendedAction?.trim(), controlPlanItems: linked.get(r.rowId) ?? 0 };
    }).sort((a, b) => Number(b.actionRequired) - Number(a.actionRequired) || b.rpn - a.rpn || a.rowId.localeCompare(b.rowId));
    const required = rows.filter((r) => r.actionRequired);
    return {
      pfmeaId: pfmea.id, pfmeaNo: pfmea.pfmeaNo, revision: pfmea.revision, status: pfmea.status, threshold, severityCritical: SEVERITY_CRITICAL, rows,
      summary: { total: rows.length, actionRequired: required.length, withoutRecommendedAction: required.filter((r) => !r.hasRecommendedAction).length, withoutControlPlan: required.filter((r) => r.controlPlanItems === 0).length },
    };
  }
}
