// 협력사 감사(SQA, DEC-QMS-WEB-049-7). 일정 → 실시(점검표 판정·지적) → 완료 → 지적을 SCAR로 전환 → 종결.
// 점검표·지적은 감사 행 JSON이고 모든 변경은 version 확인 + 감사로그. 지적→SCAR는 같은 트랜잭션에서 SCAR를 만들고 지적에 scarId를 남긴다.
import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import { SupplierMessageService } from "./message.service";
import type { AnswerSqaDto, CreateSupplierAuditDto, SqaFindingDto, SqaScarDto, SupplierAuditQueryDto } from "./supplier.dto";
import { MAX_SQA_FINDINGS, sqaChecklist, sqaIncomplete, sqaNotClosable, type SqaFinding, type SqaItem } from "./sqa.policy";

type Tx = Prisma.TransactionClient;
type Audit = Prisma.SupplierAuditGetPayload<object>;
const json = (value: unknown) => value as Prisma.InputJsonValue;
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const LIST = { id: true, auditNo: true, supplierCode: true, title: true, plannedDate: true, status: true, leadAuditorId: true, version: true } as const;

@Injectable()
export class SupplierAuditService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly messages: SupplierMessageService) {}

  list(actor: ActorContext, q: SupplierAuditQueryDto) {
    return this.prisma.supplierAudit.findMany({ where: { companyCode: actor.companyCode, supplierCode: q.supplierCode, status: q.status }, select: LIST, orderBy: { plannedDate: "desc" }, take: 200 });
  }

  async get(actor: ActorContext, id: string, db: Tx | PrismaService = this.prisma) {
    const row = await db.supplierAudit.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("Supplier audit not found");
    return row;
  }

  async create(actor: ActorContext, dto: CreateSupplierAuditDto) {
    const supplier = await this.prisma.supplier.findFirst({ where: { companyCode: actor.companyCode, code: dto.supplierCode }, select: { status: true } });
    if (!supplier) throw new NotFoundException("Supplier not found");
    if (supplier.status === "TERMINATED") throw new UnprocessableEntityException("A terminated supplier cannot be audited");
    const planned = new Date(dto.plannedDate);
    if (Number.isNaN(planned.getTime()) || planned.toISOString().slice(0, 10) !== dto.plannedDate) throw new UnprocessableEntityException("plannedDate is not a valid date");
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.supplierAudit.create({ data: { id: uuidv7(), companyCode: actor.companyCode, auditNo: dto.auditNo, supplierCode: dto.supplierCode, title: dto.title, scope: dto.scope, plannedDate: planned, checklist: json(sqaChecklist()), leadAuditorId: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`Supplier audit ${dto.auditNo} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", "SupplierAudit", row.id, `${dto.auditNo} ${dto.supplierCode}`, tx, { after: { status: row.status } });
      return row;
    });
  }

  // 상태·버전을 확인하고 갱신한 뒤 감사로그를 남기는 공통 경로.
  private mutate(actor: ActorContext, id: string, rawVersion: string | undefined, allowed: string[], fn: (tx: Tx, row: Audit) => Promise<{ data: Prisma.SupplierAuditUpdateManyMutationInput; action: string; reason?: string; change?: { before?: unknown; after?: unknown } }>) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.get(actor, id, tx);
      if (!allowed.includes(row.status)) throw new ConflictException(`Supplier audit is ${row.status}`);
      const { data, action, reason, change } = await fn(tx, row);
      const done = await tx.supplierAudit.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (done.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, action, "SupplierAudit", id, reason, tx, change);
      return this.get(actor, id, tx);
    });
  }

  start(actor: ActorContext, id: string, v?: string) {
    return this.mutate(actor, id, v, ["PLANNED"], async () => ({ data: { status: "IN_PROGRESS", startedAt: new Date(), startedBy: actor.actorId }, action: "START", change: { before: { status: "PLANNED" }, after: { status: "IN_PROGRESS" } } }));
  }

  answer(actor: ActorContext, id: string, code: string, v: string | undefined, dto: AnswerSqaDto) {
    if ((dto.result === "NONCONFORM" || dto.result === "OBSERVATION") && !dto.note) throw new UnprocessableEntityException(`${dto.result} needs a note`);
    return this.mutate(actor, id, v, ["IN_PROGRESS"], async (_tx, row) => {
      const list = row.checklist as SqaItem[];
      const item = list.find((i) => i.code === code);
      if (!item) throw new NotFoundException(`Checklist item ${code} not found`);
      // MAJOR·MINOR 지적이 걸린 문항은 부적합 판정을 유지해야 한다.
      if (dto.result !== "NONCONFORM" && (row.findings as SqaFinding[]).some((f) => f.checklistCode === code && f.grade !== "OBSERVATION")) throw new UnprocessableEntityException(`Checklist item ${code} has a MAJOR or MINOR finding and must stay NONCONFORM`);
      const next: SqaItem = { ...item, result: dto.result, note: dto.note || undefined, answeredBy: actor.actorId, answeredAt: new Date().toISOString(), answerers: [...new Set([...(item.answerers ?? []), actor.actorId])] };
      return { data: { checklist: json(list.map((i) => (i.code === code ? next : i))) }, action: "ANSWER", reason: code, change: { before: { result: item.result ?? null }, after: { result: next.result } } };
    });
  }

  addFinding(actor: ActorContext, id: string, v: string | undefined, dto: SqaFindingDto) {
    return this.mutate(actor, id, v, ["IN_PROGRESS"], async (_tx, row) => {
      const findings = row.findings as SqaFinding[];
      if (findings.length >= MAX_SQA_FINDINGS) throw new UnprocessableEntityException(`A supplier audit holds at most ${MAX_SQA_FINDINGS} findings`);
      const item = dto.checklistCode ? (row.checklist as SqaItem[]).find((i) => i.code === dto.checklistCode) : undefined;
      if (dto.checklistCode && !item) throw new UnprocessableEntityException(`Checklist item ${dto.checklistCode} not found`);
      if (item && !item.result) throw new UnprocessableEntityException(`Checklist item ${item.code} must be answered before raising a finding`);
      if (item && dto.grade !== "OBSERVATION" && item.result !== "NONCONFORM") throw new UnprocessableEntityException(`A ${dto.grade} finding needs checklist item ${item.code} judged NONCONFORM`);
      const clause = dto.clause ?? item?.clause;
      if (!clause) throw new UnprocessableEntityException("clause is required when no checklist item is given");
      const finding: SqaFinding = { no: `${row.auditNo}-F${String(findings.length + 1).padStart(2, "0")}`, ...(dto.checklistCode ? { checklistCode: dto.checklistCode } : {}), clause, grade: dto.grade, description: dto.description, raisedBy: actor.actorId, raisedAt: new Date().toISOString() };
      return { data: { findings: json([...findings, finding]) }, action: "ADD_FINDING", reason: finding.no, change: { after: { grade: finding.grade, clause } } };
    });
  }

  complete(actor: ActorContext, id: string, v?: string) {
    return this.mutate(actor, id, v, ["IN_PROGRESS"], async (_tx, row) => {
      const problem = sqaIncomplete(row.checklist as SqaItem[], row.findings as SqaFinding[]);
      if (problem) throw new UnprocessableEntityException(problem);
      return { data: { status: "COMPLETED", completedAt: new Date(), completedBy: actor.actorId }, action: "COMPLETE", change: { before: { status: "IN_PROGRESS" }, after: { status: "COMPLETED" } } };
    });
  }

  // MAJOR·MINOR 지적을 협력사 SCAR로 전환한다. 같은 지적은 한 번만(scarId), 같은 감사 행 version으로 동시 전환을 막는다.
  toScar(actor: ActorContext, id: string, findingNo: string, v: string | undefined, dto: SqaScarDto) {
    const dueAt = new Date(dto.dueAt);
    if (dueAt.getTime() <= Date.now()) throw new UnprocessableEntityException("dueAt must be in the future");
    if (dueAt.getTime() > Date.now() + 366 * 86_400_000) throw new UnprocessableEntityException("dueAt cannot be more than a year away");
    return this.mutate(actor, id, v, ["IN_PROGRESS", "COMPLETED"], async (tx, row) => {
      const findings = row.findings as SqaFinding[];
      const f = findings.find((x) => x.no === findingNo);
      if (!f) throw new NotFoundException("Finding not found");
      if (f.grade === "OBSERVATION") throw new UnprocessableEntityException("Only a MAJOR or MINOR finding becomes a SCAR");
      if (f.scarId) throw new ConflictException(`Finding already converted to SCAR ${f.scarNo}`);
      const supplier = await tx.supplier.findFirst({ where: { companyCode: actor.companyCode, code: row.supplierCode }, select: { status: true } });
      if (!supplier || supplier.status === "TERMINATED") throw new UnprocessableEntityException("The supplier is not active");
      const scarNo = `S-${f.no}`;
      const scar = await tx.scar.create({ data: { id: uuidv7(), companyCode: actor.companyCode, scarNo, supplierCode: row.supplierCode, title: `협력사 감사 지적 ${f.no} (${f.grade})`.slice(0, 300), description: `[${row.auditNo}] ${f.clause}: ${f.description}`.slice(0, 4000), dueAt, issuedBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`SCAR ${scarNo} already exists`) : error; });
      await this.platform.audit(actor, "ISSUE", "Scar", scar.id, scarNo, tx, { after: { sourceAudit: row.auditNo, finding: f.no } });
      await this.messages.enqueue(tx, [{ companyCode: actor.companyCode, supplierCode: row.supplierCode, kind: "SCAR_ISSUED", title: `SCAR ${scarNo} 발행: ${scar.title}`, link: `/scars/${scar.id}`, dedupeKey: `scar:${scar.id}:issued` }]);
      const next = findings.map((x) => (x.no === f.no ? { ...x, scarId: scar.id, scarNo } : x));
      return { data: { findings: json(next) }, action: "FINDING_TO_SCAR", reason: `${f.no} → ${scarNo}`, change: { after: { scarId: scar.id } } };
    });
  }

  // 종결은 승인자 중 감사에 참여하지 않은 사람이, 모든 MAJOR·MINOR 지적의 SCAR가 종결된 뒤에 한다.
  close(actor: ActorContext, id: string, v?: string) {
    return this.mutate(actor, id, v, ["COMPLETED"], async (tx, row) => {
      const findings = row.findings as SqaFinding[];
      if (row.leadAuditorId === actor.actorId) throw new ForbiddenException("The lead auditor cannot close their own audit");
      if (row.startedBy === actor.actorId || row.completedBy === actor.actorId || (row.checklist as SqaItem[]).some((i) => i.answeredBy === actor.actorId || i.answerers?.includes(actor.actorId)) || findings.some((f) => f.raisedBy === actor.actorId)) throw new ForbiddenException("An auditor who ran the audit, answered items or raised findings cannot close it");
      const ids = findings.flatMap((f) => (f.scarId ? [f.scarId] : []));
      const scars = ids.length ? await tx.scar.findMany({ where: { id: { in: ids }, companyCode: actor.companyCode }, select: { id: true, status: true, issuedBy: true } }) : [];
      if (scars.some((s) => s.issuedBy === actor.actorId)) throw new ForbiddenException("Whoever issued a SCAR from this audit cannot close it");
      const problem = sqaNotClosable(findings, new Map(scars.map((s) => [s.id, s.status])));
      if (problem) throw new UnprocessableEntityException(problem);
      return { data: { status: "CLOSED", closedAt: new Date(), closedBy: actor.actorId }, action: "CLOSE", change: { before: { status: "COMPLETED" }, after: { status: "CLOSED" } } };
    });
  }
}
