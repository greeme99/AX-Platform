// 내부감사(DEC-QMS-WEB-052). 1단계: 계획·일정(연도별 목록·감사원 배정·독립성·취소). 2단계: 점검표·수행(시작·판정·지적·완료). 3단계: 지적→기존 CAPA 생성. 4단계: 보고서 작성·검토 종결.
// 모든 변경은 version 확인 + 감사로그. 감사원은 같은 회사의 알려진 사용자여야 하고 대상 부서 소속이면 안 된다.
import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { AnswerAuditItemDto, AuditCapaDto, AuditFindingDto, AuditReportDto, CreateInternalAuditPlanDto, InternalAuditPlanQueryDto, ReplaceAuditorsDto } from "./internal-audit.dto";
import { assertAuditors, assertPlannedDate, auditChecklist, auditIncomplete, auditNotClosable, isAuditor, MAX_AUDIT_FINDINGS, type AuditFinding, type AuditItem, type AuditReport, type Auditor } from "./internal-audit.policy";

type Tx = Prisma.TransactionClient;
type Audit = Prisma.InternalAuditPlanGetPayload<object>;
const json = (value: unknown) => value as Prisma.InputJsonValue;
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const LIST = { id: true, auditNo: true, year: true, title: true, auditeeDepartment: true, plannedDate: true, status: true, leadAuditorId: true, version: true } as const;

@Injectable()
export class InternalAuditPlanService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  list(actor: ActorContext, q: InternalAuditPlanQueryDto) {
    return this.prisma.internalAuditPlan.findMany({ where: { companyCode: actor.companyCode, year: q.year, status: q.status }, select: LIST, orderBy: [{ plannedDate: "asc" }, { auditNo: "asc" }], take: 200 });
  }

  async get(actor: ActorContext, id: string, db: Tx | PrismaService = this.prisma) {
    const row = await db.internalAuditPlan.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("Internal audit not found");
    return row;
  }

  private async assertKnown(db: Tx | PrismaService, actor: ActorContext, auditors: Auditor[]) {
    const known = new Set((await db.actorDirectory.findMany({ where: { companyCode: actor.companyCode, actorId: { in: auditors.map((a) => a.actorId) } }, select: { actorId: true } })).map((k) => k.actorId));
    const unknown = auditors.filter((a) => !known.has(a.actorId)).map((a) => a.actorId);
    if (unknown.length) throw new UnprocessableEntityException(`Unknown QMS users in this company: ${unknown.join(", ")}`);
  }

  async create(actor: ActorContext, dto: CreateInternalAuditPlanDto) {
    const planned = assertPlannedDate(dto.plannedDate, new Date());
    assertAuditors(dto.auditeeDepartment, dto.leadAuditorId, dto.auditors);
    return this.prisma.$transaction(async (tx) => {
      await this.assertKnown(tx, actor, dto.auditors);
      const row = await tx.internalAuditPlan.create({ data: { id: uuidv7(), companyCode: actor.companyCode, auditNo: dto.auditNo, year: planned.getUTCFullYear(), title: dto.title, scope: dto.scope, auditeeDepartment: dto.auditeeDepartment, plannedDate: planned, auditors: json(dto.auditors), leadAuditorId: dto.leadAuditorId, checklist: json([]), createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`Internal audit ${dto.auditNo} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", "InternalAuditPlan", row.id, `${dto.auditNo} ${dto.auditeeDepartment}`, tx, { after: { year: row.year, plannedDate: dto.plannedDate, leadAuditorId: dto.leadAuditorId, auditors: dto.auditors } });
      return row;
    });
  }

  // 상태·버전을 확인하고 갱신한 뒤 감사로그를 남기는 공통 경로.
  private mutate(actor: ActorContext, id: string, rawVersion: string | undefined, allowed: string[], fn: (tx: Tx, row: Audit) => Promise<{ data: Prisma.InternalAuditPlanUpdateManyMutationInput; action: string; reason?: string; change?: { before?: unknown; after?: unknown } }>) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.get(actor, id, tx);
      if (!allowed.includes(row.status)) throw new ConflictException(`Internal audit is ${row.status}`);
      const { data, action, reason, change } = await fn(tx, row);
      const done = await tx.internalAuditPlan.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (done.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, action, "InternalAuditPlan", id, reason, tx, change);
      return this.get(actor, id, tx);
    });
  }

  // 감사원 교체(전체). 예정 상태에서만, 대상 부서 독립성을 다시 검사한다.
  replaceAuditors(actor: ActorContext, id: string, v: string | undefined, dto: ReplaceAuditorsDto) {
    return this.mutate(actor, id, v, ["PLANNED"], async (tx, row) => {
      assertAuditors(row.auditeeDepartment, dto.leadAuditorId, dto.auditors);
      await this.assertKnown(tx, actor, dto.auditors);
      return { data: { auditors: json(dto.auditors), leadAuditorId: dto.leadAuditorId }, action: "UPDATE_AUDITORS", change: { before: { leadAuditorId: row.leadAuditorId, auditors: row.auditors }, after: { leadAuditorId: dto.leadAuditorId, auditors: dto.auditors } } };
    });
  }

  cancel(actor: ActorContext, id: string, v?: string) {
    return this.mutate(actor, id, v, ["PLANNED"], async () => ({ data: { status: "CANCELLED" }, action: "CANCEL", change: { before: { status: "PLANNED" }, after: { status: "CANCELLED" } } }));
  }

  private assertAuditor(row: Audit, actor: ActorContext, leadOnly = false) {
    if (!isAuditor(row.auditors as unknown as Auditor[], actor.actorId)) throw new ForbiddenException("Only an assigned auditor can conduct this audit");
    if (leadOnly && row.leadAuditorId !== actor.actorId) throw new ForbiddenException("Only the lead auditor can do this");
  }

  // 시작(팀장). 이때 점검표를 채운다.
  start(actor: ActorContext, id: string, v?: string) {
    return this.mutate(actor, id, v, ["PLANNED"], async (_tx, row) => {
      this.assertAuditor(row, actor, true);
      return { data: { status: "IN_PROGRESS", checklist: json(auditChecklist()), startedAt: new Date(), startedBy: actor.actorId }, action: "START", change: { before: { status: "PLANNED" }, after: { status: "IN_PROGRESS" } } };
    });
  }

  answer(actor: ActorContext, id: string, code: string, v: string | undefined, dto: AnswerAuditItemDto) {
    if ((dto.result === "NONCONFORM" || dto.result === "OBSERVATION") && !dto.note) throw new UnprocessableEntityException(`${dto.result} needs a note`);
    return this.mutate(actor, id, v, ["IN_PROGRESS"], async (_tx, row) => {
      this.assertAuditor(row, actor);
      const list = row.checklist as AuditItem[];
      const item = list.find((i) => i.code === code);
      if (!item) throw new NotFoundException(`Checklist item ${code} not found`);
      // MAJOR·MINOR 지적이 걸린 문항은 부적합 판정을 유지해야 한다.
      if (dto.result !== "NONCONFORM" && (row.findings as AuditFinding[]).some((f) => f.checklistCode === code && f.grade !== "OBSERVATION")) throw new UnprocessableEntityException(`Checklist item ${code} has a MAJOR or MINOR finding and must stay NONCONFORM`);
      const next: AuditItem = { ...item, result: dto.result, note: dto.note || undefined, answeredBy: actor.actorId, answeredAt: new Date().toISOString(), answerers: [...new Set([...(item.answerers ?? []), actor.actorId])] };
      return { data: { checklist: json(list.map((i) => (i.code === code ? next : i))) }, action: "ANSWER", reason: code, change: { before: { result: item.result ?? null }, after: { result: next.result } } };
    });
  }

  addFinding(actor: ActorContext, id: string, v: string | undefined, dto: AuditFindingDto) {
    return this.mutate(actor, id, v, ["IN_PROGRESS"], async (_tx, row) => {
      this.assertAuditor(row, actor);
      const findings = row.findings as AuditFinding[];
      if (findings.length >= MAX_AUDIT_FINDINGS) throw new UnprocessableEntityException(`An audit holds at most ${MAX_AUDIT_FINDINGS} findings`);
      const item = dto.checklistCode ? (row.checklist as AuditItem[]).find((i) => i.code === dto.checklistCode) : undefined;
      if (dto.checklistCode && !item) throw new UnprocessableEntityException(`Checklist item ${dto.checklistCode} not found`);
      if (item && !item.result) throw new UnprocessableEntityException(`Checklist item ${item.code} must be answered before raising a finding`);
      if (item && dto.grade !== "OBSERVATION" && item.result !== "NONCONFORM") throw new UnprocessableEntityException(`A ${dto.grade} finding needs checklist item ${item.code} judged NONCONFORM`);
      const clause = dto.clause ?? item?.clause;
      if (!clause) throw new UnprocessableEntityException("clause is required when no checklist item is given");
      const finding: AuditFinding = { no: `${row.auditNo}-F${String(findings.length + 1).padStart(2, "0")}`, ...(dto.checklistCode ? { checklistCode: dto.checklistCode } : {}), clause, grade: dto.grade, description: dto.description, raisedBy: actor.actorId, raisedAt: new Date().toISOString() };
      return { data: { findings: json([...findings, finding]) }, action: "ADD_FINDING", reason: finding.no, change: { after: { grade: finding.grade, clause } } };
    });
  }

  // 완료(팀장). 전 문항 판정 + 부적합 문항마다 지적.
  complete(actor: ActorContext, id: string, v?: string) {
    return this.mutate(actor, id, v, ["IN_PROGRESS"], async (_tx, row) => {
      this.assertAuditor(row, actor, true);
      const problem = auditIncomplete(row.checklist as AuditItem[], row.findings as AuditFinding[]);
      if (problem) throw new UnprocessableEntityException(problem);
      return { data: { status: "COMPLETED", completedAt: new Date(), completedBy: actor.actorId }, action: "COMPLETE", change: { before: { status: "IN_PROGRESS" }, after: { status: "COMPLETED" } } };
    });
  }

  // MAJOR·MINOR 지적을 기존 CAPA로 전환한다(DRAFT 생성, 이후 흐름은 CAPA 모듈). 같은 지적은 한 번만(capaId), 감사 행 version으로 동시 전환을 막는다.
  toCapa(actor: ActorContext, id: string, findingNo: string, v: string | undefined, dto: AuditCapaDto) {
    const due = new Date(dto.dueDate);
    if (Number.isNaN(due.getTime()) || due.getTime() <= Date.now()) throw new UnprocessableEntityException("dueDate must be in the future");
    if (due.getTime() > Date.now() + 366 * 86_400_000) throw new UnprocessableEntityException("dueDate cannot be more than a year away");
    return this.mutate(actor, id, v, ["IN_PROGRESS", "COMPLETED"], async (tx, row) => {
      this.assertAuditor(row, actor);
      const findings = row.findings as AuditFinding[];
      const f = findings.find((x) => x.no === findingNo);
      if (!f) throw new NotFoundException("Finding not found");
      if (f.grade === "OBSERVATION") throw new UnprocessableEntityException("Only a MAJOR or MINOR finding becomes a CAPA");
      if (f.capaId) throw new ConflictException(`Finding already converted to CAPA ${f.capaId}`);
      const capa = await tx.capa.create({ data: { id: uuidv7(), companyCode: actor.companyCode, title: `내부감사 지적 ${f.no} (${f.grade})`.slice(0, 300), sourceReference: json({ sourceSystem: "QMS", referenceType: "INTERNAL_AUDIT_FINDING", referenceId: f.no }), dueDate: due, createdBy: actor.actorId } });
      await this.platform.audit(actor, "CREATE", "Capa", capa.id, f.no, tx, { after: { sourceAudit: row.auditNo, finding: f.no } });
      return { data: { findings: json(findings.map((x) => (x.no === f.no ? { ...x, capaId: capa.id } : x))) }, action: "FINDING_TO_CAPA", reason: `${f.no} → ${capa.id}`, change: { after: { capaId: capa.id } } };
    });
  }

  // 보고서 작성·수정(팀장, COMPLETED만). 종결 전까지 덮어쓸 수 있고 version으로 직렬화한다.
  writeReport(actor: ActorContext, id: string, v: string | undefined, dto: AuditReportDto) {
    return this.mutate(actor, id, v, ["COMPLETED"], async (_tx, row) => {
      this.assertAuditor(row, actor, true);
      const report: AuditReport = { summary: dto.summary, conclusion: dto.conclusion, writtenBy: actor.actorId, writtenAt: new Date().toISOString() };
      return { data: { report: json(report) }, action: "WRITE_REPORT", reason: dto.conclusion, change: { before: { conclusion: (row.report as AuditReport | null)?.conclusion ?? null }, after: { conclusion: dto.conclusion } } };
    });
  }

  // 종결(검토): 수행에 참여하지 않은 승인자가, 보고서가 있고 모든 MAJOR·MINOR 지적의 CAPA가 종결된 뒤에 한다.
  close(actor: ActorContext, id: string, v?: string) {
    return this.mutate(actor, id, v, ["COMPLETED"], async (tx, row) => {
      const findings = row.findings as AuditFinding[];
      const report = row.report as AuditReport | null;
      const involved = new Set<string>([row.leadAuditorId, row.createdBy, ...(row.auditors as unknown as Auditor[]).map((a) => a.actorId), ...(row.startedBy ? [row.startedBy] : []), ...(row.completedBy ? [row.completedBy] : []), ...(report ? [report.writtenBy] : []), ...(row.checklist as AuditItem[]).flatMap((i) => i.answerers ?? (i.answeredBy ? [i.answeredBy] : [])), ...findings.map((f) => f.raisedBy)]);
      if (involved.has(actor.actorId)) throw new ForbiddenException("Whoever took part in this audit cannot close it");
      if (!report) throw new UnprocessableEntityException("A report is required before closing");
      const ids = findings.flatMap((f) => (f.capaId ? [f.capaId] : []));
      const capas = ids.length ? await tx.capa.findMany({ where: { id: { in: ids }, companyCode: actor.companyCode }, select: { id: true, status: true, createdBy: true } }) : [];
      if (capas.some((c) => c.createdBy === actor.actorId)) throw new ForbiddenException("Whoever raised a CAPA from this audit cannot close it");
      const problem = auditNotClosable(findings, new Map(capas.map((c) => [c.id, c.status])));
      if (problem) throw new UnprocessableEntityException(problem);
      await this.platform.event("com.ax.qms.internal-audit.closed.v1", { auditPlanId: id, companyCode: actor.companyCode }, tx);
      return { data: { status: "CLOSED", closedAt: new Date(), closedBy: actor.actorId }, action: "CLOSE", change: { before: { status: "COMPLETED" }, after: { status: "CLOSED" } } };
    });
  }
}
