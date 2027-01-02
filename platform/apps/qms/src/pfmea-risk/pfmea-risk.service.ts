// PFMEA 행별 RPN·위험 판정과 관리계획 연결 현황을 읽기 전용으로 계산한다(DEC-QMS-WEB-054-1).
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import { actionPriority } from "../qualityplan/qualityplan.policy";
import type { ActionQueryDto, CancelPfmeaActionDto, CompletePfmeaActionDto, CreatePfmeaActionDto, CreateRowLinkDto, FeedbackQueryDto, LinkQueryDto, RiskQueryDto } from "./pfmea-risk.dto";
import { assertActionDue, FEEDBACK_DEFAULT_DAYS, linkKeyOf, reviewSuggested, REVIEW_DEFAULT_MIN_COUNT, riskReason, rpnOf, RPN_DEFAULT_THRESHOLD, SEVERITY_CRITICAL } from "./pfmea-risk.policy";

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
      await this.platform.event("com.ax.qms.pfmea-action.created.v1", { pfmeaActionId: row.id, pfmeaId, companyCode: actor.companyCode }, tx);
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

  // ---- 3단계: 불량·NCR 피드백
  async listLinks(actor: ActorContext, pfmeaId: string, q: LinkQueryDto) {
    await this.activePfmea(actor, pfmeaId);
    return this.prisma.pfmeaRowLink.findMany({ where: { companyCode: actor.companyCode, pfmeaId, rowId: q.rowId }, orderBy: [{ rowId: "asc" }, { createdAt: "asc" }, { id: "asc" }], take: 500 });
  }

  // 참조 연결(append-only). 불량 코드는 활성 DEFECT 카탈로그에, NCR은 같은 회사에 있어야 한다.
  async createLink(actor: ActorContext, pfmeaId: string, dto: CreateRowLinkDto) {
    if (!dto.defectCode && !dto.ncrId) throw new UnprocessableEntityException("defectCode or ncrId is required");
    return this.prisma.$transaction(async (tx) => {
      const pfmea = await this.activePfmea(actor, pfmeaId, tx);
      if (pfmea.status !== "ACTIVE") throw new ConflictException(`PFMEA is ${pfmea.status}; links need an ACTIVE PFMEA`);
      if (!(pfmea.items as unknown as Row[]).some((r) => r.rowId === dto.rowId)) throw new UnprocessableEntityException(`rowId ${dto.rowId} is not in the PFMEA`);
      if (dto.defectCode && !(await tx.defectCatalogItem.findFirst({ where: { companyCode: actor.companyCode, kind: "DEFECT", code: dto.defectCode, active: true }, select: { id: true } }))) throw new UnprocessableEntityException("defectCode is not an active DEFECT catalog code");
      if (dto.ncrId && !(await tx.nonconformance.findFirst({ where: { id: dto.ncrId, companyCode: actor.companyCode }, select: { id: true } }))) throw new UnprocessableEntityException("ncrId does not match any NCR of this company");
      const row = await tx.pfmeaRowLink.create({ data: { id: uuidv7(), companyCode: actor.companyCode, pfmeaId, rowId: dto.rowId, defectCode: dto.defectCode, ncrId: dto.ncrId, note: dto.note, linkKey: linkKeyOf(dto.rowId, dto.defectCode, dto.ncrId), createdBy: actor.actorId } })
        .catch((error: unknown) => { throw error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" ? new ConflictException("This link already exists") : error; });
      await this.platform.audit(actor, "CREATE", "PfmeaRowLink", row.id, `${pfmea.pfmeaNo}/${dto.rowId}`, tx, { after: { defectCode: dto.defectCode, ncrId: dto.ncrId } });
      return row;
    });
  }

  // 행별로 연결된 불량 코드·NCR이 최근 days일 안에 만든 NCR을 센다(같은 NCR은 한 번만). 같은 제품의 현장 고장(DEC-055)·신뢰성 시험 고장 수(연결된 불량 코드만)를 더해
  // 근거 합계(evidenceCount)가 minCount 이상이면 발생도 재검토를 제안한다(DEC-055-4). 신뢰성 불합격 NCR은 불량 코드를 싣지 않아 이중 집계되지 않는다.
  async feedback(actor: ActorContext, pfmeaId: string, q: FeedbackQueryDto) {
    const days = q.days ?? FEEDBACK_DEFAULT_DAYS;
    const minCount = q.minCount ?? REVIEW_DEFAULT_MIN_COUNT;
    const pfmea = await this.activePfmea(actor, pfmeaId);
    const links = await this.prisma.pfmeaRowLink.findMany({ where: { companyCode: actor.companyCode, pfmeaId }, take: 500 });
    const since = new Date(Date.now() - days * 86_400_000);
    const codes = [...new Set(links.flatMap((l) => (l.defectCode ? [l.defectCode] : [])))];
    const ncrIds = [...new Set(links.flatMap((l) => (l.ncrId ? [l.ncrId] : [])))];
    const ncrs = codes.length || ncrIds.length
      ? await this.prisma.nonconformance.findMany({ where: { companyCode: actor.companyCode, createdAt: { gte: since }, OR: [...(ncrIds.length ? [{ id: { in: ncrIds } }] : []), ...(codes.length ? [{ defectCodes: { hasSome: codes } }] : [])] }, select: { id: true, defectCodes: true }, take: 5000 })
      : [];
    const fieldRows = codes.length ? await this.prisma.fieldFailure.findMany({ where: { companyCode: actor.companyCode, productId: pfmea.productId, failedAt: { gte: since }, defectCode: { in: codes } }, select: { defectCode: true }, take: 5000 }) : [];
    const testRows = codes.length ? await this.prisma.reliabilityTestResult.findMany({ where: { companyCode: actor.companyCode, productId: pfmea.productId, testedAt: { gte: since } }, select: { failures: true }, take: 5000 }) : [];
    const testByCode = new Map<string, number>();
    for (const t of testRows) for (const f of t.failures as unknown as { defectCode: string; count: number }[]) if (codes.includes(f.defectCode)) testByCode.set(f.defectCode, (testByCode.get(f.defectCode) ?? 0) + f.count);
    const rows = (pfmea.items as unknown as Row[]).map((r) => {
      const mine = links.filter((l) => l.rowId === r.rowId);
      const rowCodes = new Set(mine.flatMap((l) => (l.defectCode ? [l.defectCode] : [])));
      const rowNcrs = new Set(mine.flatMap((l) => (l.ncrId ? [l.ncrId] : [])));
      const observed = ncrs.filter((n) => rowNcrs.has(n.id) || n.defectCodes.some((c) => rowCodes.has(c))).length;
      const field = fieldRows.filter((f) => f.defectCode !== null && rowCodes.has(f.defectCode)).length;
      const test = [...rowCodes].reduce((sum, c) => sum + (testByCode.get(c) ?? 0), 0);
      const evidence = observed + field + test;
      return { rowId: r.rowId, processStep: r.processStep, failureMode: r.failureMode, occurrence: r.occurrence, linkedDefectCodes: [...rowCodes].sort(), linkedNcrIds: [...rowNcrs].sort(), observedNcrCount: observed, fieldFailureCount: field, reliabilityFailureCount: test, evidenceCount: evidence, reviewSuggested: reviewSuggested(evidence, minCount) };
    }).sort((a, b) => b.evidenceCount - a.evidenceCount || a.rowId.localeCompare(b.rowId));
    return { pfmeaId: pfmea.id, pfmeaNo: pfmea.pfmeaNo, revision: pfmea.revision, days, minCount, since: since.toISOString(), rows, summary: { total: rows.length, linkedRows: rows.filter((r) => r.linkedDefectCodes.length + r.linkedNcrIds.length > 0).length, reviewSuggested: rows.filter((r) => r.reviewSuggested).length } };
  }
}
