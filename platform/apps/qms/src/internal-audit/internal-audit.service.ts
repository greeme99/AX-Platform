// 내부감사(DEC-QMS-WEB-052). 1단계: 계획·일정(연도별 목록·감사원 배정·독립성·취소). 점검표·수행·CAPA·보고서는 후속 단계.
// 모든 변경은 version 확인 + 감사로그. 감사원은 같은 회사의 알려진 사용자여야 하고 대상 부서 소속이면 안 된다.
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { CreateInternalAuditPlanDto, InternalAuditPlanQueryDto, ReplaceAuditorsDto } from "./internal-audit.dto";
import { assertAuditors, assertPlannedDate, type Auditor } from "./internal-audit.policy";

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
}
