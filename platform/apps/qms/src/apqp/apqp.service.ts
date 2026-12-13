// APQP(DEC-QMS-WEB-046): 제품별 프로젝트 5단계 게이트. 표준 산출물 증빙(문서·URL)과 시스템 산출물(ACTIVE PFMEA·관리계획, APPROVED FAI) 충족 시 승인자가 게이트를 통과시킨다(작성자 제외).
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PlmProductClient } from "../plm/plm-product.client";
import { PrismaService } from "../prisma/prisma";
import { assertDifferentActor } from "../quality/quality.policy";
import type { ApqpQueryDto, CreateApqpProjectDto, ReasonDto, SetDeliverableDto } from "./apqp.dto";
import { assertGateReady, assertRef, type Deliverable, missingForGate, newDeliverables, PHASES } from "./apqp.policy";

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;
type Row = Prisma.ApqpProjectGetPayload<object>;
const json = (value: unknown) => value as Prisma.InputJsonValue;
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

// 같은 제품의 시스템 산출물 충족 여부(PFMEA·CONTROL_PLAN·FAI 키).
export async function systemStatus(db: Db, companyCode: string, productId: string): Promise<Record<string, boolean>> {
  const [pfmea, plan, fai] = await Promise.all([
    db.pfmea.count({ where: { companyCode, productId, status: "ACTIVE" } }),
    db.controlPlan.count({ where: { companyCode, productId, status: "ACTIVE" } }),
    db.firstArticleInspection.count({ where: { companyCode, productId, status: "APPROVED" } }),
  ]);
  return { PFMEA: pfmea > 0, CONTROL_PLAN: plan > 0, FAI: fai > 0 };
}

@Injectable()
export class ApqpService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly plm: PlmProductClient) {}

  private async get(actor: ActorContext, id: string, db: Db = this.prisma) {
    const row = await db.apqpProject.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("ApqpProject not found");
    return row;
  }
  // 응답: 저장 값 + 시스템 산출물 충족(systemOk)·현재 단계 미충족 목록(gateMissing).
  private async view(row: Row, db: Db = this.prisma) {
    const systemOk = await systemStatus(db, row.companyCode, row.productId);
    const deliverables = row.deliverables as unknown as Deliverable[];
    return { ...row, systemOk, gateMissing: row.status === "ACTIVE" ? missingForGate(deliverables, row.currentPhase, systemOk) : [] };
  }

  list(actor: ActorContext, q: ApqpQueryDto) {
    return this.prisma.apqpProject.findMany({ where: { companyCode: actor.companyCode, status: q.status, productId: q.productId }, orderBy: { createdAt: "desc" }, take: 200 });
  }
  async getOne(actor: ActorContext, id: string) { return this.view(await this.get(actor, id)); }

  async create(actor: ActorContext, dto: CreateApqpProjectDto) {
    await this.plm.assertProduct(actor.companyCode, dto.productId);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.apqpProject.create({ data: { id: uuidv7(), companyCode: actor.companyCode, projectNo: dto.projectNo, title: dto.title, productId: dto.productId, deliverables: json(newDeliverables()), createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`ApqpProject ${dto.projectNo} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", "ApqpProject", row.id, dto.projectNo, tx, { after: { projectNo: dto.projectNo, productId: dto.productId } });
      return this.view(row, tx);
    });
  }

  private async mutate(actor: ActorContext, id: string, rawVersion: string | undefined, fn: (tx: Tx, row: Row) => Promise<{ data: Prisma.ApqpProjectUpdateManyMutationInput; action: string; reason?: string; change?: { before?: unknown; after?: unknown } }>) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.get(actor, id, tx);
      if (row.status !== "ACTIVE") throw new ConflictException(`ApqpProject is ${row.status}, expected ACTIVE`);
      if (row.version !== expected) throw new ConflictException("Version conflict");
      const { data, action, reason, change } = await fn(tx, row);
      const result = await tx.apqpProject.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, action, "ApqpProject", id, reason, tx, change);
      return this.view(await this.get(actor, id, tx), tx);
    });
  }

  // 문서형 산출물 증빙 설정·해제. 현재 단계 이하만, SYSTEM 산출물은 서버가 판정하므로 설정 불가.
  setDeliverable(actor: ActorContext, id: string, v: string | undefined, dto: SetDeliverableDto) {
    return this.mutate(actor, id, v, async (tx, row) => {
      const list = row.deliverables as unknown as Deliverable[];
      const target = list.find((d) => d.key === dto.key);
      if (!target) throw new UnprocessableEntityException(`Unknown deliverable ${dto.key}`);
      if (target.kind === "SYSTEM") throw new UnprocessableEntityException(`${dto.key} is judged from system records`);
      if (target.phase > row.currentPhase) throw new UnprocessableEntityException(`Phase ${target.phase} has not started`);
      let next: Deliverable;
      if (!dto.refType) next = { ...target, refType: null, refId: null, refUri: null };
      else {
        assertRef(dto.refType, dto.refId, dto.refUri);
        if (dto.refType === "DOCUMENT" && !(await tx.controlledDocument.findFirst({ where: { id: dto.refId, companyCode: actor.companyCode }, select: { id: true } }))) throw new UnprocessableEntityException(`Document ${dto.refId} not found`);
        next = { ...target, refType: dto.refType, refId: dto.refType === "DOCUMENT" ? dto.refId! : null, refUri: dto.refType === "URL" ? dto.refUri! : null };
      }
      return { data: { deliverables: json(list.map((d) => (d.key === dto.key ? next : d))) }, action: "SET_DELIVERABLE", change: { before: { key: dto.key, refType: target.refType }, after: { key: dto.key, refType: next.refType, refId: next.refId, refUri: next.refUri } } };
    });
  }

  // 게이트 승인: 현재 단계 필수 산출물 충족(422 + 누락 목록), 작성자 제외. 마지막 단계면 COMPLETED.
  approveGate(actor: ActorContext, id: string, v?: string) {
    return this.mutate(actor, id, v, async (tx, row) => {
      assertDifferentActor(actor.actorId, row.createdBy, "gate approval");
      const systemOk = await systemStatus(tx, actor.companyCode, row.productId);
      assertGateReady(missingForGate(row.deliverables as unknown as Deliverable[], row.currentPhase, systemOk), row.currentPhase);
      const phase = row.currentPhase;
      const last = phase === PHASES[PHASES.length - 1];
      const gates = { ...(row.gates as Record<string, unknown>), [String(phase)]: { approvedBy: actor.actorId, approvedAt: new Date().toISOString() } };
      return { data: { gates: json(gates), ...(last ? { status: "COMPLETED" } : { currentPhase: phase + 1 }) }, action: "APPROVE_GATE", change: { before: { phase }, after: { phase: last ? phase : phase + 1, status: last ? "COMPLETED" : "ACTIVE" } } };
    });
  }
  cancel(actor: ActorContext, id: string, v: string | undefined, dto: ReasonDto) {
    return this.mutate(actor, id, v, async () => ({ data: { status: "CANCELLED", cancelReason: dto.reason }, action: "CANCEL", reason: dto.reason, change: { after: { status: "CANCELLED" } } }));
  }
}
