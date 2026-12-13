// PPAP 제출 건(DEC-QMS-WEB-046): AIAG 18요소·제출 레벨 1~5 고정 매트릭스. 제출 요소 증빙이 모두 있어야 고객 제출을 기록하고, 고객 승인·반려는 수동 기록(제출자와 다른 승인자).
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PlmProductClient } from "../plm/plm-product.client";
import { PrismaService } from "../prisma/prisma";
import { assertDifferentActor } from "../quality/quality.policy";
import type { CreatePpapDto, PpapDecisionDto, PpapQueryDto, SubmitPpapDto, UpdatePpapDto } from "./apqp.dto";
import { applyElementUpdates, assertReadyToSubmit, changeLevel, newElements, type PpapElement, SYSTEM_ELEMENTS } from "./apqp.policy";

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;
type Row = Prisma.PpapSubmissionGetPayload<object>;
const json = (value: unknown) => value as Prisma.InputJsonValue;
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

@Injectable()
export class PpapService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly plm: PlmProductClient) {}

  private async get(actor: ActorContext, id: string, db: Db = this.prisma) {
    const row = await db.ppapSubmission.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("PpapSubmission not found");
    return row;
  }
  list(actor: ActorContext, q: PpapQueryDto) {
    return this.prisma.ppapSubmission.findMany({ where: { companyCode: actor.companyCode, status: q.status, productId: q.productId }, orderBy: { createdAt: "desc" }, take: 200 });
  }
  getOne(actor: ActorContext, id: string) { return this.get(actor, id); }

  // 증빙 존재 확인. SYSTEM: 같은 제품의 ACTIVE PFMEA·ACTIVE 관리계획·APPROVED FAI, DOCUMENT: 회사 문서.
  private async assertEvidence(db: Db, companyCode: string, productId: string, elements: PpapElement[]) {
    for (const e of elements) {
      if (e.refType === "SYSTEM") {
        const type = SYSTEM_ELEMENTS[e.no];
        const found = type === "PFMEA" ? await db.pfmea.findFirst({ where: { id: e.refId!, companyCode, productId, status: "ACTIVE" }, select: { id: true } })
          : type === "CONTROL_PLAN" ? await db.controlPlan.findFirst({ where: { id: e.refId!, companyCode, productId, status: "ACTIVE" }, select: { id: true } })
          : await db.firstArticleInspection.findFirst({ where: { id: e.refId!, companyCode, productId, status: "APPROVED" }, select: { id: true } });
        if (!found) throw new UnprocessableEntityException(`Element ${e.no}: ${type} ${e.refId} not found for this product (ACTIVE/APPROVED required)`);
      } else if (e.refType === "DOCUMENT") {
        if (!(await db.controlledDocument.findFirst({ where: { id: e.refId!, companyCode }, select: { id: true } }))) throw new UnprocessableEntityException(`Element ${e.no}: document ${e.refId} not found`);
      }
    }
  }

  async create(actor: ActorContext, dto: CreatePpapDto) {
    await this.plm.assertProduct(actor.companyCode, dto.productId);
    return this.prisma.$transaction(async (tx) => {
      if (dto.apqpProjectId) {
        const p = await tx.apqpProject.findFirst({ where: { id: dto.apqpProjectId, companyCode: actor.companyCode } });
        if (!p) throw new UnprocessableEntityException(`ApqpProject ${dto.apqpProjectId} not found`);
        if (p.productId !== dto.productId) throw new UnprocessableEntityException("ApqpProject belongs to a different product");
      }
      const row = await tx.ppapSubmission.create({ data: { id: uuidv7(), companyCode: actor.companyCode, ppapNo: dto.ppapNo, productId: dto.productId, apqpProjectId: dto.apqpProjectId, customerCode: dto.customerCode, level: dto.level, elements: json(newElements(dto.level)), createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`PpapSubmission ${dto.ppapNo} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", "PpapSubmission", row.id, dto.ppapNo, tx, { after: { ppapNo: dto.ppapNo, productId: dto.productId, level: dto.level, customerCode: dto.customerCode } });
      return row;
    });
  }

  private async mutate(actor: ActorContext, id: string, rawVersion: string | undefined, expect: string, fn: (tx: Tx, row: Row) => Promise<{ data: Prisma.PpapSubmissionUpdateManyMutationInput; action: string; reason?: string; change?: { before?: unknown; after?: unknown } }>) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.get(actor, id, tx);
      if (row.status !== expect) throw new ConflictException(`PpapSubmission is ${row.status}, expected ${expect}`);
      if (row.version !== expected) throw new ConflictException("Version conflict");
      const { data, action, reason, change } = await fn(tx, row);
      const result = await tx.ppapSubmission.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, action, "PpapSubmission", id, reason, tx, change);
      return this.get(actor, id, tx);
    });
  }

  // DRAFT 편집: 레벨 변경(요구 수준만 새 매트릭스, 증빙 유지)과 요소 증빙·N/A 갱신.
  update(actor: ActorContext, id: string, v: string | undefined, dto: UpdatePpapDto) {
    if (dto.level === undefined && !dto.elements) throw new UnprocessableEntityException("level or elements is required");
    return this.mutate(actor, id, v, "DRAFT", async (tx, row) => {
      let elements = row.elements as unknown as PpapElement[];
      if (dto.level !== undefined) elements = changeLevel(elements, dto.level);
      if (dto.elements) {
        elements = applyElementUpdates(elements, dto.elements);
        await this.assertEvidence(tx, actor.companyCode, row.productId, elements.filter((e) => dto.elements!.some((u) => u.no === e.no)));
      }
      return { data: { level: dto.level ?? row.level, elements: json(elements) }, action: "UPDATE", change: { before: { level: row.level }, after: { level: dto.level ?? row.level, elements: dto.elements?.map((e) => e.no) ?? [] } } };
    });
  }

  // 고객 제출 기록: 제출 요소 증빙(또는 허용된 N/A)이 모두 있어야 하고, 시스템 증빙은 제출 시점에 다시 확인한다.
  submit(actor: ActorContext, id: string, v: string | undefined, dto: SubmitPpapDto) {
    return this.mutate(actor, id, v, "DRAFT", async (tx, row) => {
      const elements = row.elements as unknown as PpapElement[];
      assertReadyToSubmit(elements);
      await this.assertEvidence(tx, actor.companyCode, row.productId, elements);
      return { data: { status: "SUBMITTED", submittedBy: actor.actorId, submittedAt: new Date(), customerDocumentNo: dto.customerDocumentNo ?? null }, action: "SUBMIT", change: { before: { status: "DRAFT" }, after: { status: "SUBMITTED", customerDocumentNo: dto.customerDocumentNo ?? null } } };
    });
  }

  // 고객 결정 기록(수동): 제출자와 다른 승인자. 반려는 고객 메모(사유) 필수. 이후 변경은 새 건.
  decide(actor: ActorContext, id: string, v: string | undefined, dto: PpapDecisionDto) {
    return this.mutate(actor, id, v, "SUBMITTED", async (_tx, row) => {
      assertDifferentActor(actor.actorId, row.submittedBy, "decision");
      if (dto.decision === "REJECTED" && !dto.customerNote) throw new UnprocessableEntityException("customerNote is required to record a rejection");
      return { data: { status: dto.decision, decidedBy: actor.actorId, decidedAt: new Date(), customerNote: dto.customerNote ?? null }, action: dto.decision === "APPROVED" ? "CUSTOMER_APPROVE" : "CUSTOMER_REJECT", reason: dto.customerNote, change: { before: { status: "SUBMITTED" }, after: { status: dto.decision } } };
    });
  }
}
