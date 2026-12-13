// 내부감사 계획·실시·지적, 지적 종결과 출처 공통 통합 조치(담당자 완료 → 별도 검토자 검증)를 감사로그와 함께 처리한다(P7, DEC-QMS-WEB-033).
import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { ActionQueryDto, AnswerItemDto, AuditQueryDto, CancelActionDto, CompleteActionDto, CreateActionDto, CreateAuditDto, CreateFindingDto, FindingQueryDto, VerifyActionDto } from "./audit.dto";
import { type ActionSource, assertAuditComplete, assertFindingClosable, type ChecklistItem, checklistFor } from "./audit.policy";

type Tx = Prisma.TransactionClient;
const json = (value: unknown) => value as Prisma.InputJsonValue;
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
type HistoryEntry = { kind: string; note: string; evidenceUri?: string; at: string; by: string };
const today = () => new Date(new Date().toISOString().slice(0, 10));
// CapaAction 상태를 통합 조치 상태로 맞춘다(CAPA 조치는 CAPA 화면에서만 처리, 여기서는 읽기 전용).
const CAPA_STATUS: Record<string, string> = { OPEN: "OPEN", IN_PROGRESS: "OPEN", COMPLETED: "COMPLETED", CANCELLED: "CANCELLED" };
// 열람 역할이 없는 사용자(현장 검사원)는 본인 담당 조치만 본다(P7 보안 검토 M1).
const ACTION_READERS = new Set(["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"]);
const ownActionsOnly = (actor: ActorContext) => !actor.roles.some((r) => ACTION_READERS.has(r));

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  // ── 내부감사 ──
  listAudits(actor: ActorContext, q: AuditQueryDto) {
    return this.prisma.internalAudit.findMany({ where: { companyCode: actor.companyCode, status: q.status }, orderBy: { plannedDate: "desc" }, take: 200, select: { id: true, auditNo: true, title: true, standard: true, auditType: true, area: true, plannedDate: true, status: true, leadAuditorId: true, version: true, _count: { select: { findings: true } } } });
  }

  async getAudit(actor: ActorContext, id: string, tx: Tx | PrismaService = this.prisma) {
    const row = await tx.internalAudit.findFirst({ where: { id, companyCode: actor.companyCode }, include: { findings: { orderBy: { findingNo: "asc" } } } });
    if (!row) throw new NotFoundException("Audit not found");
    return row;
  }

  createAudit(actor: ActorContext, dto: CreateAuditDto) {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.internalAudit.create({ data: { id: uuidv7(), companyCode: actor.companyCode, auditNo: dto.auditNo, title: dto.title, standard: dto.standard, auditType: dto.auditType, area: dto.area, scope: dto.scope, plannedDate: new Date(dto.plannedDate), checklist: json(checklistFor(dto.standard)), leadAuditorId: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`Audit ${dto.auditNo} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", "InternalAudit", row.id, dto.auditNo, tx, { after: { auditNo: row.auditNo, standard: row.standard, status: row.status } });
      return row;
    });
  }

  // 상태·버전을 확인하고 갱신한 뒤 감사로그를 남기는 공통 경로.
  private async mutateAudit(actor: ActorContext, id: string, rawVersion: string | undefined, expectStatus: string, fn: (tx: Tx, row: Awaited<ReturnType<AuditService["getAudit"]>>) => Promise<{ data: Prisma.InternalAuditUpdateManyMutationInput; action: string; reason?: string; change?: { before?: unknown; after?: unknown } }>) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.getAudit(actor, id, tx);
      if (row.status !== expectStatus) throw new ConflictException(`Audit is ${row.status}, expected ${expectStatus}`);
      const { data, action, reason, change } = await fn(tx, row);
      const result = await tx.internalAudit.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, action, "InternalAudit", id, reason, tx, change);
      return this.getAudit(actor, id, tx);
    });
  }

  startAudit(actor: ActorContext, id: string, v?: string) {
    return this.mutateAudit(actor, id, v, "PLANNED", async () => ({ data: { status: "IN_PROGRESS", startedAt: new Date() }, action: "START", change: { before: { status: "PLANNED" }, after: { status: "IN_PROGRESS" } } }));
  }

  answerItem(actor: ActorContext, id: string, code: string, v: string | undefined, dto: AnswerItemDto) {
    if ((dto.result === "NONCONFORM" || dto.result === "OBSERVATION") && !dto.note) throw new UnprocessableEntityException(`${dto.result} needs a note`);
    return this.mutateAudit(actor, id, v, "IN_PROGRESS", async (_tx, row) => {
      const list = row.checklist as ChecklistItem[];
      const item = list.find((i) => i.code === code);
      if (!item) throw new NotFoundException(`Checklist item ${code} not found`);
      // MAJOR·MINOR 지적이 걸린 문항은 부적합 판정을 유지해야 한다(보고서 모순 방지).
      if (dto.result !== "NONCONFORM" && row.findings.some((f) => f.checklistCode === code && f.grade !== "OBSERVATION")) throw new UnprocessableEntityException(`Checklist item ${code} has a MAJOR or MINOR finding and must stay NONCONFORM`);
      const next = { ...item, result: dto.result, note: dto.note || undefined, answeredBy: actor.actorId, answeredAt: new Date().toISOString() };
      return { data: { checklist: json(list.map((i) => (i.code === code ? next : i))) }, action: "ANSWER", reason: code, change: { before: { result: item.result ?? null, note: item.note ?? null }, after: { result: next.result, note: next.note ?? null } } };
    });
  }

  addFinding(actor: ActorContext, id: string, v: string | undefined, dto: CreateFindingDto) {
    return this.mutateAudit(actor, id, v, "IN_PROGRESS", async (tx, row) => {
      const item = dto.checklistCode ? (row.checklist as ChecklistItem[]).find((i) => i.code === dto.checklistCode) : undefined;
      if (dto.checklistCode && !item) throw new UnprocessableEntityException(`Checklist item ${dto.checklistCode} not found`);
      if (item && !item.result) throw new UnprocessableEntityException(`Checklist item ${item.code} must be answered before raising a finding`);
      if (item && dto.grade !== "OBSERVATION" && item.result !== "NONCONFORM") throw new UnprocessableEntityException(`A ${dto.grade} finding needs checklist item ${item.code} judged NONCONFORM`);
      const clause = dto.clause ?? item?.clause;
      if (!clause) throw new UnprocessableEntityException("clause is required when no checklist item is given");
      const findingNo = `${row.auditNo}-F${String(row.findings.length + 1).padStart(2, "0")}`;
      const finding = await tx.auditFinding.create({ data: { id: uuidv7(), companyCode: actor.companyCode, auditId: id, findingNo, checklistCode: dto.checklistCode, clause, grade: dto.grade, description: dto.description, createdBy: actor.actorId } });
      await this.platform.audit(actor, "CREATE", "AuditFinding", finding.id, findingNo, tx, { after: { auditId: id, grade: dto.grade, clause } });
      return { data: {}, action: "ADD_FINDING", reason: findingNo };
    });
  }

  completeAudit(actor: ActorContext, id: string, v?: string) {
    return this.mutateAudit(actor, id, v, "IN_PROGRESS", async (_tx, row) => {
      assertAuditComplete(row.checklist as ChecklistItem[], row.findings);
      return { data: { status: "COMPLETED", completedAt: new Date() }, action: "COMPLETE", change: { before: { status: "IN_PROGRESS" }, after: { status: "COMPLETED", findings: row.findings.length } } };
    });
  }

  // 감사 종결은 승인자 중 감사에 참여하지 않은 사람(책임자·판정자·지적 등록자 제외)이, 모든 지적이 종결된 뒤에 한다.
  closeAudit(actor: ActorContext, id: string, v?: string) {
    return this.mutateAudit(actor, id, v, "COMPLETED", async (_tx, row) => {
      if (row.leadAuditorId === actor.actorId) throw new ForbiddenException("The lead auditor cannot close their own audit");
      if ((row.checklist as ChecklistItem[]).some((i) => i.answeredBy === actor.actorId) || row.findings.some((f) => f.createdBy === actor.actorId)) throw new ForbiddenException("An auditor who answered items or raised findings cannot close the audit");
      const open = row.findings.filter((f) => f.status !== "CLOSED");
      if (open.length) throw new UnprocessableEntityException(`Findings still open: ${open.map((f) => f.findingNo).join(", ")}`);
      return { data: { status: "CLOSED", closedAt: new Date(), closedBy: actor.actorId }, action: "CLOSE", change: { before: { status: "COMPLETED" }, after: { status: "CLOSED" } } };
    });
  }

  // ── 지적사항 ──
  async listFindings(actor: ActorContext, q: FindingQueryDto) {
    const rows = await this.prisma.auditFinding.findMany({ where: { companyCode: actor.companyCode, status: q.status }, orderBy: { createdAt: "desc" }, take: 500, include: { audit: { select: { auditNo: true, title: true, status: true, leadAuditorId: true } } } });
    const actions = await this.prisma.qualityAction.groupBy({ by: ["sourceId", "status"], where: { companyCode: actor.companyCode, sourceType: "AUDIT_FINDING", sourceId: { in: rows.map((r) => r.id) } }, _count: true });
    return rows.map((r) => ({ ...r, actionCounts: Object.fromEntries(actions.filter((a) => a.sourceId === r.id).map((a) => [a.status, a._count])) }));
  }

  // 지적 종결은 승인자 중 지적을 낸 사람이 아닌 사람이 한다(감사 완료 후).
  async closeFinding(actor: ActorContext, id: string, rawVersion?: string) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM qms.audit_findings WHERE id = ${id}::uuid AND company_code = ${actor.companyCode} FOR UPDATE`;
      const row = await tx.auditFinding.findFirst({ where: { id, companyCode: actor.companyCode }, include: { audit: { select: { status: true } } } });
      if (!row) throw new NotFoundException("Finding not found");
      if (row.status === "CLOSED") throw new ConflictException("Finding is closed");
      if (row.audit.status !== "COMPLETED") throw new ConflictException("Findings close after the audit is completed");
      if (row.createdBy === actor.actorId) throw new ForbiddenException("The auditor who raised the finding cannot close it");
      assertFindingClosable(row.grade, await tx.qualityAction.findMany({ where: { companyCode: actor.companyCode, sourceType: "AUDIT_FINDING", sourceId: id }, select: { status: true } }));
      const result = await tx.auditFinding.updateMany({ where: { id, companyCode: actor.companyCode, version: expected, status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date(), closedBy: actor.actorId, version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, "CLOSE", "AuditFinding", id, row.findingNo, tx, { before: { status: "OPEN" }, after: { status: "CLOSED" } });
      return tx.auditFinding.findFirstOrThrow({ where: { id } });
    });
  }

  // ── 통합 조치 ──
  // 출처는 같은 회사에 있고 종결되지 않아야 한다.
  private async assertSourceOpen(tx: Tx, companyCode: string, type: ActionSource, id: string) {
    const where = { id, companyCode };
    // 지적 종결과 조치 생성이 엇갈리지 않게 지적 행을 잠근다(closeFinding도 같은 잠금).
    if (type === "AUDIT_FINDING") await tx.$queryRaw`SELECT id FROM qms.audit_findings WHERE id = ${id}::uuid AND company_code = ${companyCode} FOR UPDATE`;
    const row = type === "NCR" ? await tx.nonconformance.findFirst({ where, select: { status: true } })
      : type === "AUDIT_FINDING" ? await tx.auditFinding.findFirst({ where, select: { status: true } })
      : type === "COMPLAINT" ? await tx.complaint.findFirst({ where, select: { status: true } })
      : await tx.scar.findFirst({ where, select: { status: true } });
    if (!row) throw new UnprocessableEntityException(`${type} ${id} not found`);
    if (row.status === "CLOSED") throw new UnprocessableEntityException(`${type} ${id} is closed`);
  }

  async listActions(actor: ActorContext, rawQuery: ActionQueryDto) {
    const q = ownActionsOnly(actor) ? { ...rawQuery, ownerId: actor.actorId } : rawQuery;
    const now = today().getTime();
    const own = q.sourceType === "CAPA" ? [] : await this.prisma.qualityAction.findMany({ where: { companyCode: actor.companyCode, sourceType: q.sourceType, sourceId: q.sourceId, status: q.status, ownerId: q.ownerId }, orderBy: { dueDate: "asc" }, take: 500 });
    const capaStatuses = q.status ? Object.keys(CAPA_STATUS).filter((k) => CAPA_STATUS[k] === q.status) : undefined;
    const capa = q.sourceType && q.sourceType !== "CAPA" ? [] : await this.prisma.capaAction.findMany({ where: { capa: { companyCode: actor.companyCode }, capaId: q.sourceId, ownerId: q.ownerId, status: capaStatuses ? { in: capaStatuses as never } : undefined }, orderBy: { dueDate: "asc" }, take: 500, include: { capa: { select: { title: true } } } });
    const rows = [
      ...own.map((a) => ({ id: a.id, sourceType: a.sourceType, sourceId: a.sourceId, title: a.title, ownerId: a.ownerId, dueDate: a.dueDate, status: a.status, completedBy: a.completedBy, version: a.version, readOnly: false })),
      ...capa.map((a) => ({ id: a.id, sourceType: "CAPA", sourceId: a.capaId, title: `${a.capa.title} · ${a.description}`.slice(0, 300), ownerId: a.ownerId, dueDate: a.dueDate, status: CAPA_STATUS[a.status], completedBy: a.completedBy, version: null, readOnly: true })),
    ];
    return rows.map((r) => ({ ...r, overdue: r.status === "OPEN" && r.dueDate.getTime() < now })).sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime());
  }

  async getAction(actor: ActorContext, id: string, tx: Tx | PrismaService = this.prisma) {
    const row = await tx.qualityAction.findFirst({ where: { id, companyCode: actor.companyCode, ...(ownActionsOnly(actor) ? { ownerId: actor.actorId } : {}) } });
    if (!row) throw new NotFoundException("Action not found");
    // 감사 지적 출처는 화면 링크용으로 감사 ID·지적 번호를 붙인다.
    const finding = row.sourceType === "AUDIT_FINDING" ? await tx.auditFinding.findFirst({ where: { id: row.sourceId, companyCode: actor.companyCode }, select: { auditId: true, findingNo: true } }) : null;
    return { ...row, finding, overdue: row.status === "OPEN" && row.dueDate.getTime() < today().getTime() };
  }

  async createAction(actor: ActorContext, dto: CreateActionDto) {
    return this.prisma.$transaction(async (tx) => {
      await this.assertSourceOpen(tx, actor.companyCode, dto.sourceType, dto.sourceId);
      // 담당자는 이 회사에서 QMS를 쓴 적 있는 사용자여야 한다(오타로 아무도 못 받는 조치 방지).
      if (!(await tx.actorDirectory.count({ where: { companyCode: actor.companyCode, actorId: dto.ownerId } }))) throw new UnprocessableEntityException(`Owner ${dto.ownerId} is not a known QMS user in this company`);
      const row = await tx.qualityAction.create({ data: { id: uuidv7(), companyCode: actor.companyCode, sourceType: dto.sourceType, sourceId: dto.sourceId, title: dto.title, description: dto.description, ownerId: dto.ownerId, dueDate: new Date(dto.dueDate), createdBy: actor.actorId } });
      await this.platform.audit(actor, "CREATE", "QualityAction", row.id, `${dto.sourceType} ${dto.sourceId}`, tx, { after: { sourceType: row.sourceType, sourceId: row.sourceId, ownerId: row.ownerId, dueDate: dto.dueDate } });
      return row;
    });
  }

  private async mutateAction(actor: ActorContext, id: string, rawVersion: string | undefined, fn: (row: Awaited<ReturnType<AuditService["getAction"]>>) => { status: string; entry: HistoryEntry; data?: Prisma.QualityActionUpdateManyMutationInput }) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.getAction(actor, id, tx);
      const { status, entry, data } = fn(row);
      const result = await tx.qualityAction.updateMany({ where: { id, companyCode: actor.companyCode, version: expected, status: row.status }, data: { ...data, status, history: json([...(row.history as HistoryEntry[]), entry]), version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, entry.kind, "QualityAction", id, entry.note.slice(0, 2000), tx, { before: { status: row.status }, after: { status } });
      return this.getAction(actor, id, tx);
    });
  }

  completeAction(actor: ActorContext, id: string, v: string | undefined, dto: CompleteActionDto) {
    return this.mutateAction(actor, id, v, (row) => {
      if (row.status !== "OPEN") throw new ConflictException(`Action is ${row.status}`);
      if (row.ownerId !== actor.actorId) throw new ForbiddenException("Only the action owner can complete it");
      return { status: "COMPLETED", data: { completedBy: actor.actorId }, entry: { kind: "COMPLETED", note: dto.note, evidenceUri: dto.evidenceUri, at: new Date().toISOString(), by: actor.actorId } };
    });
  }

  // 검증은 담당자·완료자가 아닌 검토자가 한다. 반려하면 OPEN으로 돌아가 담당자가 다시 완료한다.
  verifyAction(actor: ActorContext, id: string, v: string | undefined, dto: VerifyActionDto) {
    if (dto.result === "REJECTED" && !dto.comment) throw new UnprocessableEntityException("A rejection needs a comment");
    return this.mutateAction(actor, id, v, (row) => {
      if (row.status !== "COMPLETED") throw new ConflictException(`Action is ${row.status}`);
      if (row.ownerId === actor.actorId || row.completedBy === actor.actorId) throw new ForbiddenException("The owner or completer cannot verify the action");
      const entry = { kind: dto.result, note: dto.comment ?? "", at: new Date().toISOString(), by: actor.actorId };
      return dto.result === "VERIFIED" ? { status: "VERIFIED", data: { verifiedBy: actor.actorId }, entry } : { status: "OPEN", data: { completedBy: null }, entry };
    });
  }

  cancelAction(actor: ActorContext, id: string, v: string | undefined, dto: CancelActionDto) {
    return this.mutateAction(actor, id, v, (row) => {
      if (row.status !== "OPEN" && row.status !== "COMPLETED") throw new ConflictException(`Action is ${row.status}`);
      if (row.ownerId === actor.actorId || row.completedBy === actor.actorId) throw new ForbiddenException("The owner or completer cannot cancel the action");
      return { status: "CANCELLED", entry: { kind: "CANCELLED", note: dto.reason, at: new Date().toISOString(), by: actor.actorId } };
    });
  }
}
