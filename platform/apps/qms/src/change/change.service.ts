// 4M 변경관리(DEC-QMS-WEB-044): 요청(영향 항목 자동 목록화)→판정→승인(직무분리)→시행(고객 승인 증빙)→새 개정 연결→종결(초품 검증·강화 검사 기간).
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PlmProductClient } from "../plm/plm-product.client";
import { PrismaService } from "../prisma/prisma";
import { assertDifferentActor } from "../quality/quality.policy";
import type { ChangeRequestQueryDto, CloseChangeRequestDto, CreateChangeRequestDto, ImplementChangeRequestDto, LinkRevisionDto, RejectChangeRequestDto, UpdateChangeRequestDto } from "./change.dto";
import { applyVerdicts, assertOrigin, assertReadyToSubmit, assertRevisionsLinked, assertTightenedDone, type Impact, impactKey } from "./change.policy";

type Tx = Prisma.TransactionClient;
type Row = Prisma.ChangeRequestGetPayload<object>;
const json = (value: unknown) => value as Prisma.InputJsonValue;
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

// 대상 제품의 활성 검사기준·PFMEA·관리계획·신뢰성 계획, 그 검사기준의 작업표준(EFFECTIVE 문서)과 그 문서에 연결된 활성 교육 과정.
export async function collectImpacts(db: Tx | PrismaService, companyCode: string, productId: string): Promise<Impact[]> {
  const where = { companyCode, productId, status: "ACTIVE" as const };
  const [specs, pfmeas, plans, reliability] = await Promise.all([
    db.inspectionSpecification.findMany({ where, select: { id: true, code: true, revision: true, workInstructions: true }, orderBy: { code: "asc" } }),
    db.pfmea.findMany({ where, select: { id: true, pfmeaNo: true, revision: true }, orderBy: { pfmeaNo: "asc" } }),
    db.controlPlan.findMany({ where, select: { id: true, planNo: true, revision: true }, orderBy: { planNo: "asc" } }),
    db.reliabilityPlan.findMany({ where: { companyCode, productId, status: "ACTIVE" }, select: { id: true, planNo: true, revision: true }, orderBy: { planNo: "asc" } }),
  ]);
  const docNos = [...new Set(specs.flatMap((s) => (s.workInstructions as string[] | null) ?? []))];
  const docs = docNos.length ? await db.controlledDocument.findMany({ where: { companyCode, docNo: { in: docNos } }, select: { id: true, docNo: true, versions: { where: { status: "EFFECTIVE" }, select: { revision: true }, take: 1 } }, orderBy: { docNo: "asc" } }) : [];
  const effective = docs.filter((d) => d.versions.length);
  const courses = effective.length ? await db.trainingCourse.findMany({ where: { companyCode, active: true, documentId: { in: effective.map((d) => d.id) } }, select: { id: true, courseNo: true, version: true }, orderBy: { courseNo: "asc" } }) : [];
  const item = (itemType: Impact["itemType"], itemId: string, itemNo: string, revision: string | null, extra: Partial<Impact> = {}): Impact => ({ key: impactKey(itemType, itemId), itemType, itemId, itemNo, revision, verdict: "PENDING", note: null, newItemId: null, newRevision: null, ...extra });
  return [
    ...specs.map((s) => item("INSPECTION_SPEC", s.id, s.code, s.revision)),
    ...pfmeas.map((p) => item("PFMEA", p.id, p.pfmeaNo, p.revision)),
    ...plans.map((p) => item("CONTROL_PLAN", p.id, p.planNo, p.revision)),
    ...reliability.map((p) => item("RELIABILITY_PLAN", p.id, p.planNo, p.revision)),
    ...effective.map((d) => item("DOCUMENT", d.id, d.docNo, d.versions[0].revision)),
    ...courses.map((c) => item("TRAINING_COURSE", c.id, c.courseNo, null, { baseVersion: c.version })),
  ];
}

@Injectable()
export class ChangeService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly plm: PlmProductClient) {}

  private async get(actor: ActorContext, id: string, db: Tx | PrismaService = this.prisma) {
    const row = await db.changeRequest.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("ChangeRequest not found");
    return row;
  }

  list(actor: ActorContext, q: ChangeRequestQueryDto) {
    return this.prisma.changeRequest.findMany({ where: { companyCode: actor.companyCode, status: q.status, productId: q.productId, supplierCode: q.supplierCode }, orderBy: { createdAt: "desc" }, take: 200 });
  }
  getOne(actor: ActorContext, id: string) { return this.get(actor, id); }
  plmChanges(status?: string) { return this.plm.engineeringChanges(status); }

  // 미연계면 연결할 수 없다(422). 반려·취소된 PLM 변경은 연결하지 않는다.
  private async plmSnapshot(plmChangeId?: string) {
    if (!plmChangeId) return {};
    if (!this.plm.enabled) throw new UnprocessableEntityException("PLM integration is not configured");
    const change = await this.plm.engineeringChange(plmChangeId);
    if (!change) throw new UnprocessableEntityException(`PLM engineering change ${plmChangeId} not found`);
    if (change.status === "REJECTED" || change.status === "CANCELLED") throw new UnprocessableEntityException(`PLM engineering change ${change.changeNo} is ${change.status}`);
    return { plmChangeId: change.id, plmChangeNo: change.changeNo, plmChangeType: change.type, plmChangeStatus: change.status };
  }

  async create(actor: ActorContext, dto: CreateChangeRequestDto) {
    assertOrigin(dto.origin, dto.supplierCode);
    await this.plm.assertProduct(actor.companyCode, dto.productId);
    const plm = await this.plmSnapshot(dto.plmChangeId);
    return this.prisma.$transaction(async (tx) => {
      const impacts = await collectImpacts(tx, actor.companyCode, dto.productId);
      const row = await tx.changeRequest.create({ data: { id: uuidv7(), companyCode: actor.companyCode, changeNo: dto.changeNo, title: dto.title, category: dto.category, description: dto.description, productId: dto.productId, origin: dto.origin, supplierCode: dto.supplierCode, ...plm, customerApprovalRequired: dto.customerApprovalRequired ?? false, tightenedLots: dto.tightenedLots, impacts: json(impacts), createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`ChangeRequest ${dto.changeNo} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", "ChangeRequest", row.id, dto.changeNo, tx, { after: { changeNo: dto.changeNo, category: dto.category, productId: dto.productId, origin: dto.origin, supplierCode: dto.supplierCode ?? null, plmChangeNo: plm.plmChangeNo ?? null, impacts: impacts.length } });
      return row;
    });
  }

  // 상태·버전 확인 후 갱신·감사로그.
  private async mutate(actor: ActorContext, id: string, rawVersion: string | undefined, expect: string[], fn: (tx: Tx, row: Row) => Promise<{ data: Prisma.ChangeRequestUpdateManyMutationInput; action: string; reason?: string; change?: { before?: unknown; after?: unknown } }>) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.get(actor, id, tx);
      if (!expect.includes(row.status)) throw new ConflictException(`ChangeRequest is ${row.status}, expected ${expect.join(" or ")}`);
      if (row.version !== expected) throw new ConflictException("Version conflict");
      const { data, action, reason, change } = await fn(tx, row);
      const result = await tx.changeRequest.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, action, "ChangeRequest", id, reason, tx, change);
      return this.get(actor, id, tx);
    });
  }
  private impacts(row: Row) { return row.impacts as unknown as Impact[]; }

  update(actor: ActorContext, id: string, v: string | undefined, dto: UpdateChangeRequestDto) {
    return this.mutate(actor, id, v, ["DRAFT"], async (_tx, row) => {
      const impacts = applyVerdicts(this.impacts(row), dto.impacts);
      return { data: { impacts: json(impacts) }, action: "UPDATE", change: { after: { verdicts: dto.impacts.map((i) => `${i.key}=${i.verdict}`) } } };
    });
  }
  submit(actor: ActorContext, id: string, v?: string) {
    return this.mutate(actor, id, v, ["DRAFT"], async (_tx, row) => {
      assertReadyToSubmit(this.impacts(row));
      return { data: { status: "PENDING_APPROVAL" }, action: "SUBMIT", change: { before: { status: "DRAFT" }, after: { status: "PENDING_APPROVAL" } } };
    });
  }
  approve(actor: ActorContext, id: string, v?: string) {
    return this.mutate(actor, id, v, ["PENDING_APPROVAL"], async (_tx, row) => {
      assertDifferentActor(actor.actorId, row.createdBy, "approval");
      return { data: { status: "APPROVED", approvedBy: actor.actorId, approvedAt: new Date() }, action: "APPROVE", change: { before: { status: "PENDING_APPROVAL" }, after: { status: "APPROVED" } } };
    });
  }
  reject(actor: ActorContext, id: string, v: string | undefined, dto: RejectChangeRequestDto) {
    return this.mutate(actor, id, v, ["PENDING_APPROVAL"], async () => ({ data: { status: "REJECTED", rejectReason: dto.reason }, action: "REJECT", reason: dto.reason, change: { before: { status: "PENDING_APPROVAL" }, after: { status: "REJECTED" } } }));
  }
  cancel(actor: ActorContext, id: string, v: string | undefined, dto: RejectChangeRequestDto) {
    return this.mutate(actor, id, v, ["DRAFT", "PENDING_APPROVAL", "APPROVED"], async (_tx, row) => ({ data: { status: "CANCELLED", rejectReason: dto.reason }, action: "CANCEL", reason: dto.reason, change: { before: { status: row.status }, after: { status: "CANCELLED" } } }));
  }
  // 시행: 고객 승인 필요 변경은 증빙 참조 없이는 시작할 수 없다.
  implement(actor: ActorContext, id: string, v: string | undefined, dto: ImplementChangeRequestDto) {
    return this.mutate(actor, id, v, ["APPROVED"], async (_tx, row) => {
      if (row.customerApprovalRequired && !dto.customerApprovalReference) throw new UnprocessableEntityException("customerApprovalReference is required before implementation");
      return { data: { status: "IN_IMPLEMENTATION", implementedBy: actor.actorId, implementedAt: new Date(), customerApprovalReference: dto.customerApprovalReference ?? null }, action: "IMPLEMENT", change: { before: { status: "APPROVED" }, after: { status: "IN_IMPLEMENTATION", customerApprovalReference: dto.customerApprovalReference ?? null } } };
    });
  }

  // 개정 필요 항목에 새 개정을 연결한다. 같은 번호의 다른 개정이 현재 활성(문서는 EFFECTIVE)이어야 한다. 교육 과정은 과정이 갱신(버전 증가)됐어야 한다.
  linkRevision(actor: ActorContext, id: string, v: string | undefined, dto: LinkRevisionDto) {
    return this.mutate(actor, id, v, ["IN_IMPLEMENTATION"], async (tx, row) => {
      const impacts = this.impacts(row);
      const target = impacts.find((i) => i.key === dto.key);
      if (!target) throw new UnprocessableEntityException(`Unknown impact ${dto.key}`);
      if (target.verdict !== "REVISION_REQUIRED") throw new UnprocessableEntityException(`Impact ${target.itemNo} is ${target.verdict}`);
      const newRevision = await this.resolveRevision(tx, actor.companyCode, target, dto.newItemId);
      const next = impacts.map((i) => (i.key === dto.key ? { ...i, newItemId: dto.newItemId, newRevision } : i));
      return { data: { impacts: json(next) }, action: "LINK_REVISION", change: { before: { key: dto.key, revision: target.revision, newRevision: target.newRevision ?? null }, after: { key: dto.key, newItemId: dto.newItemId, newRevision } } };
    });
  }
  private async resolveRevision(tx: Tx, companyCode: string, i: Impact, newItemId: string): Promise<string> {
    const invalid = (why: string) => new UnprocessableEntityException(`New revision for ${i.itemNo} ${why}`);
    const check = (r: { revision: string; status: string; no: string } | null) => {
      if (!r || r.no !== i.itemNo) throw invalid("not found");
      if (r.revision === i.revision) throw invalid("must be a different revision");
      if (r.status !== "ACTIVE") throw invalid(`is ${r.status}, expected ACTIVE`);
      return r.revision;
    };
    switch (i.itemType) {
      case "INSPECTION_SPEC": { const r = await tx.inspectionSpecification.findFirst({ where: { id: newItemId, companyCode } }); return check(r && { revision: r.revision, status: r.status, no: r.code }); }
      case "PFMEA": { const r = await tx.pfmea.findFirst({ where: { id: newItemId, companyCode } }); return check(r && { revision: r.revision, status: r.status, no: r.pfmeaNo }); }
      case "CONTROL_PLAN": { const r = await tx.controlPlan.findFirst({ where: { id: newItemId, companyCode } }); return check(r && { revision: r.revision, status: r.status, no: r.planNo }); }
      case "RELIABILITY_PLAN": { const r = await tx.reliabilityPlan.findFirst({ where: { id: newItemId, companyCode } }); return check(r && { revision: r.revision, status: r.status, no: r.planNo }); }
      case "DOCUMENT": {
        const r = await tx.documentVersion.findFirst({ where: { id: newItemId, companyCode, documentId: i.itemId } });
        if (!r) throw invalid("not found");
        if (r.revision === i.revision) throw invalid("must be a different revision");
        if (r.status !== "EFFECTIVE") throw invalid(`is ${r.status}, expected EFFECTIVE`);
        return r.revision;
      }
      case "TRAINING_COURSE": {
        const r = newItemId === i.itemId ? await tx.trainingCourse.findFirst({ where: { id: newItemId, companyCode } }) : null;
        if (!r) throw invalid("must be the same training course");
        if (!r.active) throw invalid("is inactive");
        if (r.version <= (i.baseVersion ?? 0)) throw invalid("has not been updated since the change request");
        return `v${r.version}`;
      }
    }
  }

  // 종결: 개정 연결 완료 + 시행 이후 제품의 초품 검증(FAI 승인 또는 검사 Lot 합격) + 강화 검사 기간(N Lot 합격).
  close(actor: ActorContext, id: string, v: string | undefined, dto: CloseChangeRequestDto) {
    return this.mutate(actor, id, v, ["IN_IMPLEMENTATION"], async (tx, row) => {
      assertRevisionsLinked(this.impacts(row));
      const since = row.implementedAt!;
      if (dto.verificationType === "FAI") {
        const fai = await tx.firstArticleInspection.findFirst({ where: { id: dto.verificationId, companyCode: actor.companyCode } });
        if (!fai || fai.productId !== row.productId) throw new UnprocessableEntityException("FAI not found for this product");
        if (fai.status !== "APPROVED") throw new UnprocessableEntityException(`FAI is ${fai.status}, expected APPROVED`);
        if (fai.createdAt < since) throw new UnprocessableEntityException("FAI must be created after implementation");
      } else {
        const lot = await tx.inspectionLot.findFirst({ where: { id: dto.verificationId, companyCode: actor.companyCode } });
        if (!lot || lot.productId !== row.productId) throw new UnprocessableEntityException("Inspection lot not found for this product");
        if (lot.status !== "COMPLETED" || lot.decision !== "PASS") throw new UnprocessableEntityException(`Inspection lot is ${lot.status}/${lot.decision}, expected COMPLETED/PASS`);
        if (lot.createdAt < since) throw new UnprocessableEntityException("Inspection lot must be created after implementation");
      }
      // ponytail: 강화 검사 기간은 종결 게이트(시행 이후 합격 Lot 수)만 둔다, 샘플링 엄격도 자동 전환이 필요하면 sampling 상태와 연동.
      const passed = row.tightenedLots ? await tx.inspectionLot.count({ where: { companyCode: actor.companyCode, productId: row.productId, status: "COMPLETED", decision: "PASS", createdAt: { gte: since } } }) : 0;
      assertTightenedDone(passed, row.tightenedLots);
      return { data: { status: "CLOSED", verificationType: dto.verificationType, verificationId: dto.verificationId, closedBy: actor.actorId, closedAt: new Date() }, action: "CLOSE", change: { before: { status: "IN_IMPLEMENTATION" }, after: { status: "CLOSED", verificationType: dto.verificationType, verificationId: dto.verificationId, passedLots: passed } } };
    });
  }
}
