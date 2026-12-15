// PFMEA 행별 RPN·위험 판정과 관리계획 연결 현황을 읽기 전용으로 계산한다(DEC-QMS-WEB-054-1).
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import { actionPriority } from "../qualityplan/qualityplan.policy";
import type { ActionQueryDto, CancelPfmeaActionDto, CompletePfmeaActionDto, CreatePfmeaActionDto, RiskQueryDto } from "./pfmea-risk.dto";
import { assertActionDue, riskReason, rpnOf, RPN_DEFAULT_THRESHOLD, SEVERITY_CRITICAL } from "./pfmea-risk.policy";

interface Row { rowId: string; processStep: string; failureMode: string; severity: number; occurrence: number; detection: number; recommendedAction?: string }

@Injectable()
export class PfmeaRiskService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  async risk(actor: ActorContext, id: string, q: RiskQueryDto) {
    const threshold = q.threshold ?? RPN_DEFAULT_THRESHOLD;
    const pfmea = await this.prisma.pfmea.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!pfmea) throw new NotFoundException("PFMEA not found");
    const plans = await this.prisma.controlPlan.findMany({ where: { companyCode: actor.companyCode, pfmeaId: id, status: "ACTIVE" }, select: { items: true } });
    const linked = new Map<string, number>();
    for (const plan of plans) for (const item of plan.items as unknown as { pfmeaRowId?: string }[]) if (item.pfmeaRowId) linked.set(item.pfmeaRowId, (linked.get(item.pfmeaRowId) ?? 0) + 1);
    const actions = await this.prisma.pfmeaAction.findMany({ where: { companyCode: actor.companyCode, pfmeaId: id, status: { in: ["OPEN", "DONE"] } }, orderBy: [{ completedAt: "desc" }, { id: "desc" }] });
    const rows = (pfmea.items as unknown as Row[]).map((r) => {
      const mine = actions.filter((a) => a.rowId === r.rowId);
      const latest = mine.find((a) => a.status === "DONE");
      const residual = latest ? { residualRpn: latest.residualRpn, residualAp: latest.residualAp, residualActionRequired: riskReason(latest.newSeverity ?? r.severity, latest.residualRpn ?? 0, threshold) !== null } : { residualRpn: null, residualAp: null, residualActionRequired: null };
      const rpn = rpnOf(r.severity, r.occurrence, r.detection);
      const reason = riskReason(r.severity, rpn, threshold);
      return { rowId: r.rowId, processStep: r.processStep, failureMode: r.failureMode, severity: r.severity, occurrence: r.occurrence, detection: r.detection, rpn, ap: actionPriority(r.severity, r.occurrence, r.detection), actionRequired: reason !== null, reason, hasRecommendedAction: !!r.recommendedAction?.trim(), controlPlanItems: linked.get(r.rowId) ?? 0, openActions: mine.filter((a) => a.status === "OPEN").length, doneActions: mine.filter((a) => a.status === "DONE").length, ...residual };
    }).sort((a, b) => Number(b.actionRequired) - Number(a.actionRequired) || b.rpn - a.rpn || a.rowId.localeCompare(b.rowId));
    const required = rows.filter((r) => r.actionRequired);
    return {
      pfmeaId: pfmea.id, pfmeaNo: pfmea.pfmeaNo, revision: pfmea.revision, status: pfmea.status, threshold, severityCritical: SEVERITY_CRITICAL, rows,
      summary: { total: rows.length, actionRequired: required.length, withoutRecommendedAction: required.filter((r) => !r.hasRecommendedAction).length, withoutControlPlan: required.filter((r) => r.controlPlanItems === 0).length, withoutAnyAction: required.filter((r) => r.openActions + r.doneActions === 0).length },
    };
  }

  // ---- 2단계: 조치 추적
  private async activePfmea(actor: ActorContext, id: string, db: Pick<PrismaService, "pfmea"> = this.prisma) {
    const pfmea = await db.pfmea.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!pfmea) throw new NotFoundException("PFMEA not found");
    return pfmea;
  }

  async listActions(actor: ActorContext, pfmeaId: string, q: ActionQueryDto) {
    await this.activePfmea(actor, pfmeaId);
    return this.prisma.pfmeaAction.findMany({ where: { companyCode: actor.companyCode, pfmeaId, status: q.status, rowId: q.rowId }, orderBy: [{ dueDate: "asc" }, { id: "asc" }], take: 200 });
  }

  async createAction(actor: ActorContext, pfmeaId: string, dto: CreatePfmeaActionDto) {
    const due = assertActionDue(dto.dueDate, new Date());
    return this.prisma.$transaction(async (tx) => {
      const pfmea = await this.activePfmea(actor, pfmeaId, tx);
      if (pfmea.status !== "ACTIVE") throw new ConflictException(`PFMEA is ${pfmea.status}; actions need an ACTIVE PFMEA`);
      if (!(pfmea.items as unknown as Row[]).some((r) => r.rowId === dto.rowId)) throw new UnprocessableEntityException(`rowId ${dto.rowId} is not in the PFMEA`);
      const row = await tx.pfmeaAction.create({ data: { id: uuidv7(), companyCode: actor.companyCode, pfmeaId, rowId: dto.rowId, description: dto.description, ownerId: dto.ownerId, dueDate: due, createdBy: actor.actorId } });
      await this.platform.audit(actor, "CREATE", "PfmeaAction", row.id, `${pfmea.pfmeaNo}/${dto.rowId}`, tx, { after: { rowId: dto.rowId, ownerId: dto.ownerId, dueDate: dto.dueDate } });
      return row;
    });
  }

  private async mutateAction(actor: ActorContext, id: string, rawVersion: string | undefined, data: (row: NonNullable<Awaited<ReturnType<PrismaService["pfmeaAction"]["findFirst"]>>>, pfmeaRow: Row | undefined) => { data: object; action: string; reason?: string; change: { before?: unknown; after?: unknown } }) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.pfmeaAction.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!row) throw new NotFoundException("Action not found");
      if (row.status !== "OPEN") throw new ConflictException(`Action is ${row.status}`);
      const pfmea = await tx.pfmea.findFirst({ where: { id: row.pfmeaId, companyCode: actor.companyCode } });
      const out = data(row, (pfmea?.items as unknown as Row[] | undefined)?.find((r) => r.rowId === row.rowId));
      const done = await tx.pfmeaAction.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...out.data, version: { increment: 1 } } });
      if (done.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, out.action, "PfmeaAction", id, out.reason, tx, out.change);
      return tx.pfmeaAction.findFirstOrThrow({ where: { id } });
    });
  }

  // 완료: 재평가 S·O·D로 잔여 RPN·AP를 남긴다(PFMEA 문서는 바꾸지 않는다).
  completeAction(actor: ActorContext, id: string, v: string | undefined, dto: CompletePfmeaActionDto) {
    const residualRpn = rpnOf(dto.severity, dto.occurrence, dto.detection);
    const ap = actionPriority(dto.severity, dto.occurrence, dto.detection);
    return this.mutateAction(actor, id, v, (row, pfmeaRow) => ({
      data: { status: "DONE", completedAt: new Date(), completedBy: actor.actorId, evidenceUri: dto.evidenceUri, note: dto.note, newSeverity: dto.severity, newOccurrence: dto.occurrence, newDetection: dto.detection, residualRpn, residualAp: ap },
      action: "COMPLETE", reason: dto.note,
      change: { before: pfmeaRow ? { rpn: rpnOf(pfmeaRow.severity, pfmeaRow.occurrence, pfmeaRow.detection) } : undefined, after: { rowId: row.rowId, residualRpn, residualAp: ap } },
    }));
  }

  cancelAction(actor: ActorContext, id: string, v: string | undefined, dto: CancelPfmeaActionDto) {
    return this.mutateAction(actor, id, v, () => ({ data: { status: "CANCELLED", cancelReason: dto.reason }, action: "CANCEL", reason: dto.reason, change: { before: { status: "OPEN" }, after: { status: "CANCELLED" } } }));
  }
}
