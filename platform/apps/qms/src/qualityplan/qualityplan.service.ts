// PFMEA·관리계획(검사기준과 같은 DRAFT→IN_REVIEW→ACTIVE 흐름)과 초도품 검사(FAI)를 감사로그와 함께 처리한다(P8, DEC-QMS-WEB-034).
import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PlmProductClient } from "../plm/plm-product.client";
import { PrismaService } from "../prisma/prisma";
import { assertDifferentActor, type Characteristic } from "../quality/quality.policy";
import type { CreateControlPlanDto, CreateFaiDto, CreatePfmeaDto, FaiMeasureDto, FaiQueryDto, FaiRejectDto, FaiSubmitDto, PlanQueryDto, UpdateControlPlanDto, UpdatePfmeaDto } from "./qualityplan.dto";
import { assertAllMeasured, assertAllPass, assertControlPlanCovered, assertPfmeaApprovable, assertUnique, assertValueFits, judge, withAp } from "./qualityplan.policy";

type Tx = Prisma.TransactionClient;
type Row = Record<string, any>; // ponytail: PFMEA·관리계획·FAI가 같은 흐름을 공유하도록 느슨하게 타입, 모델이 늘면 모델별 타입으로 분리
type Delegate = { findFirst(a: object): Promise<Row | null>; findMany(a: object): Promise<Row[]>; updateMany(a: object): Promise<{ count: number }>; create(a: object): Promise<Row> };
type Kind = "pfmea" | "controlPlan" | "fai";
// table·col은 상수만 쓴다(원시 SQL 조각). col은 같은 번호 묶음 잠금용 컬럼.
const KIND = {
  pfmea: { table: "pfmeas", col: "pfmea_no", no: "pfmeaNo", res: "Pfmea" },
  controlPlan: { table: "control_plans", col: "plan_no", no: "planNo", res: "ControlPlan" },
  fai: { table: "first_article_inspections", col: "fai_no", no: "faiNo", res: "FirstArticleInspection" },
} as const;
const json = (value: unknown) => value as Prisma.InputJsonValue;
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const delegate = (db: Tx | PrismaService, kind: Kind) => (kind === "pfmea" ? db.pfmea : kind === "controlPlan" ? db.controlPlan : db.firstArticleInspection) as unknown as Delegate;
type Outcome = { data: Row; action: string; reason?: string; change?: { before?: unknown; after?: unknown } };

@Injectable()
export class QualityPlanService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly plm: PlmProductClient) {}

  // ── 공통 ──
  private async get(kind: Kind, actor: ActorContext, id: string, db: Tx | PrismaService = this.prisma) {
    const row = await delegate(db, kind).findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException(`${KIND[kind].res} not found`);
    return row;
  }
  private list(kind: Kind, actor: ActorContext, where: object) {
    return delegate(this.prisma, kind).findMany({ where: { companyCode: actor.companyCode, ...where }, orderBy: { createdAt: "desc" }, take: 200 });
  }
  private async create(kind: Kind, actor: ActorContext, no: string, data: Row, after: object) {
    return this.prisma.$transaction(async (tx) => {
      const row = await delegate(tx, kind).create({ data: { id: uuidv7(), companyCode: actor.companyCode, createdBy: actor.actorId, ...data } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`${KIND[kind].res} ${no} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", KIND[kind].res, row.id, no, tx, { after });
      return row;
    });
  }
  // 같은 번호 묶음을 잠그고 상태·버전을 확인한 뒤 갱신·감사로그를 남기는 공통 경로(새 리비전 동시 승인 시 ACTIVE 이중화 방지).
  private async mutate(kind: Kind, actor: ActorContext, id: string, rawVersion: string | undefined, expectStatus: string, fn: (tx: Tx, row: Row) => Promise<Outcome>) {
    const expected = parseVersion(rawVersion);
    const { table, col, no, res } = KIND[kind];
    return this.prisma.$transaction(async (tx) => {
      const first = await this.get(kind, actor, id, tx);
      await tx.$queryRaw`SELECT id FROM ${Prisma.raw(`qms.${table}`)} WHERE company_code = ${actor.companyCode} AND ${Prisma.raw(col)} = ${first[no]} ORDER BY id FOR UPDATE`;
      const row = await this.get(kind, actor, id, tx);
      if (row.status !== expectStatus) throw new ConflictException(`${res} is ${row.status}, expected ${expectStatus}`);
      if (row.version !== expected) throw new ConflictException("Version conflict");
      const { data, action, reason, change } = await fn(tx, row);
      const result = await delegate(tx, kind).updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, action, res, id, reason, tx, change);
      return this.get(kind, actor, id, tx);
    });
  }
  private submit(kind: "pfmea" | "controlPlan", actor: ActorContext, id: string, v?: string) {
    return this.mutate(kind, actor, id, v, "DRAFT", async () => ({ data: { status: "IN_REVIEW" }, action: "SUBMIT", change: { before: { status: "DRAFT" }, after: { status: "IN_REVIEW" } } }));
  }
  // 검토: 승인이면 IN_REVIEW 유지(검토자 기록), 변경 요청이면 DRAFT로 되돌린다. 검사기준과 같은 의미.
  private review(kind: "pfmea" | "controlPlan", actor: ActorContext, id: string, v: string | undefined, approved: boolean) {
    return this.mutate(kind, actor, id, v, "IN_REVIEW", async (_tx, row) => {
      assertDifferentActor(actor.actorId, row.createdBy, "review");
      return { data: approved ? { reviewedBy: actor.actorId } : { status: "DRAFT", reviewedBy: null }, action: approved ? "REVIEW_APPROVE" : "REVIEW_REJECT" };
    });
  }
  // 승인(ACTIVE): 작성자 아님 → 종류별 사전 조건 → 같은 번호 이전 ACTIVE를 SUPERSEDED로.
  private activate(kind: "pfmea" | "controlPlan", actor: ActorContext, id: string, v: string | undefined, assertReady: (tx: Tx, row: Row) => Promise<void>) {
    return this.mutate(kind, actor, id, v, "IN_REVIEW", async (tx, row) => {
      assertDifferentActor(actor.actorId, row.createdBy, "approval");
      await assertReady(tx, row);
      const { no, res } = KIND[kind];
      const old = await delegate(tx, kind).findMany({ where: { companyCode: actor.companyCode, [no]: row[no], status: "ACTIVE", id: { not: row.id } }, select: { id: true, revision: true } });
      for (const o of old) {
        await delegate(tx, kind).updateMany({ where: { id: o.id }, data: { status: "SUPERSEDED", version: { increment: 1 } } });
        await this.platform.audit(actor, "SUPERSEDE", res, o.id, `superseded by ${row.revision}`, tx, { before: { status: "ACTIVE" }, after: { status: "SUPERSEDED" } });
      }
      return { data: { status: "ACTIVE", approvedBy: actor.actorId }, action: "ACTIVATE", change: { before: { status: "IN_REVIEW" }, after: { status: "ACTIVE", superseded: old.map((o) => o.revision) } } };
    });
  }

  // ── PFMEA ──
  listPfmeas(actor: ActorContext, q: PlanQueryDto) { return this.list("pfmea", actor, { status: q.status, productId: q.productId }); }
  getPfmea(actor: ActorContext, id: string) { return this.get("pfmea", actor, id); }
  async createPfmea(actor: ActorContext, dto: CreatePfmeaDto) {
    const items = withAp(dto.items);
    await this.plm.assertProduct(actor.companyCode, dto.productId, dto.productRevisionId);
    return this.create("pfmea", actor, dto.pfmeaNo, { pfmeaNo: dto.pfmeaNo, revision: dto.revision, title: dto.title, productId: dto.productId, productRevisionId: dto.productRevisionId, items: json(items) }, { pfmeaNo: dto.pfmeaNo, revision: dto.revision, productId: dto.productId, rows: items.length });
  }
  updatePfmea(actor: ActorContext, id: string, v: string | undefined, dto: UpdatePfmeaDto) {
    const items = dto.items ? withAp(dto.items) : undefined;
    return this.mutate("pfmea", actor, id, v, "DRAFT", async () => ({ data: { title: dto.title, items: items ? json(items) : undefined }, action: "UPDATE", change: { after: { title: dto.title, rows: items?.length } } }));
  }
  submitPfmea(actor: ActorContext, id: string, v?: string) { return this.submit("pfmea", actor, id, v); }
  reviewPfmea(actor: ActorContext, id: string, v: string | undefined, approved: boolean) { return this.review("pfmea", actor, id, v, approved); }
  activatePfmea(actor: ActorContext, id: string, v?: string) { return this.activate("pfmea", actor, id, v, async (_tx, row) => assertPfmeaApprovable(row.items)); }

  // ── 관리계획 ──
  listControlPlans(actor: ActorContext, q: PlanQueryDto) { return this.list("controlPlan", actor, { status: q.status, productId: q.productId }); }
  getControlPlan(actor: ActorContext, id: string) { return this.get("controlPlan", actor, id); }
  // 특성 코드 중복, PFMEA(ACTIVE·같은 제품)와 행 연결을 확인한다.
  private async assertPlanLinks(actor: ActorContext, productId: string, pfmeaId: string | undefined, items: { characteristicCode: string; pfmeaRowId?: string }[], db: Tx | PrismaService = this.prisma) {
    assertUnique(items.map((i) => i.characteristicCode), "characteristicCode");
    if (!pfmeaId) {
      if (items.some((i) => i.pfmeaRowId)) throw new UnprocessableEntityException("pfmeaRowId requires pfmeaId");
      return;
    }
    const pfmea = await db.pfmea.findFirst({ where: { id: pfmeaId, companyCode: actor.companyCode } });
    if (!pfmea || pfmea.status !== "ACTIVE" || pfmea.productId !== productId) throw new UnprocessableEntityException("pfmeaId must be an ACTIVE PFMEA of the same product");
    const rows = new Set((pfmea.items as { rowId: string }[]).map((r) => r.rowId));
    const bad = items.filter((i) => i.pfmeaRowId && !rows.has(i.pfmeaRowId)).map((i) => i.pfmeaRowId);
    if (bad.length) throw new UnprocessableEntityException(`pfmeaRowId not in PFMEA: ${bad.join(", ")}`);
  }
  async createControlPlan(actor: ActorContext, dto: CreateControlPlanDto) {
    await this.plm.assertProduct(actor.companyCode, dto.productId);
    await this.assertPlanLinks(actor, dto.productId, dto.pfmeaId, dto.items);
    return this.create("controlPlan", actor, dto.planNo, { planNo: dto.planNo, revision: dto.revision, phase: dto.phase, productId: dto.productId, pfmeaId: dto.pfmeaId, items: json(dto.items) }, { planNo: dto.planNo, revision: dto.revision, phase: dto.phase, productId: dto.productId, items: dto.items.length });
  }
  updateControlPlan(actor: ActorContext, id: string, v: string | undefined, dto: UpdateControlPlanDto) {
    return this.mutate("controlPlan", actor, id, v, "DRAFT", async (tx, row) => {
      const pfmeaId = dto.pfmeaId ?? row.pfmeaId ?? undefined;
      const items = dto.items ?? (row.items as { characteristicCode: string; pfmeaRowId?: string }[]);
      await this.assertPlanLinks(actor, row.productId, pfmeaId, items, tx);
      return { data: { phase: dto.phase, pfmeaId: dto.pfmeaId, items: dto.items ? json(dto.items) : undefined }, action: "UPDATE", change: { after: { phase: dto.phase, pfmeaId: dto.pfmeaId, items: dto.items?.length } } };
    });
  }
  submitControlPlan(actor: ActorContext, id: string, v?: string) { return this.submit("controlPlan", actor, id, v); }
  reviewControlPlan(actor: ActorContext, id: string, v: string | undefined, approved: boolean) { return this.review("controlPlan", actor, id, v, approved); }
  // 승인: 모든 특성 코드가 같은 회사·같은 제품 ACTIVE 검사기준의 특성에 있어야 한다.
  activateControlPlan(actor: ActorContext, id: string, v?: string) {
    return this.activate("controlPlan", actor, id, v, async (tx, row) => {
      const specs = await tx.inspectionSpecification.findMany({ where: { companyCode: actor.companyCode, productId: row.productId, status: "ACTIVE" }, select: { characteristics: true } });
      const codes = new Set(specs.flatMap((s) => (s.characteristics as unknown as Characteristic[]).map((c) => c.code)));
      assertControlPlanCovered((row.items as { characteristicCode: string }[]).map((i) => i.characteristicCode), codes);
    });
  }

  // ── 초도품 검사 ──
  listFais(actor: ActorContext, q: FaiQueryDto) { return this.list("fai", actor, { status: q.status, controlPlanId: q.controlPlanId }); }
  getFai(actor: ActorContext, id: string) { return this.get("fai", actor, id); }
  // ACTIVE 관리계획의 특성과 같은 제품 ACTIVE 검사기준의 특성 정의(한계값 등)를 생성 시점에 스냅샷한다.
  async createFai(actor: ActorContext, dto: CreateFaiDto) {
    const plan = await this.get("controlPlan", actor, dto.controlPlanId);
    if (plan.status !== "ACTIVE") throw new UnprocessableEntityException("controlPlanId must be an ACTIVE control plan");
    const specs = await this.prisma.inspectionSpecification.findMany({ where: { companyCode: actor.companyCode, productId: plan.productId, status: "ACTIVE" }, orderBy: { effectiveFrom: "desc" }, select: { characteristics: true } });
    const defs = new Map<string, Characteristic>();
    for (const c of specs.flatMap((s) => s.characteristics as unknown as Characteristic[])) if (!defs.has(c.code)) defs.set(c.code, c);
    const items = plan.items as { characteristicCode: string }[];
    assertControlPlanCovered(items.map((i) => i.characteristicCode), new Set(defs.keys()));
    const snapshot = { controlPlan: { planNo: plan.planNo, revision: plan.revision, phase: plan.phase }, characteristics: items.map((i) => ({ ...i, spec: defs.get(i.characteristicCode) })) };
    return this.create("fai", actor, dto.faiNo, { faiNo: dto.faiNo, controlPlanId: plan.id, productId: plan.productId, reason: dto.reason, snapshot: json(snapshot) }, { faiNo: dto.faiNo, controlPlanId: plan.id, reason: dto.reason });
  }
  // 측정 입력은 DRAFT에서만. 같은 특성을 다시 넣으면 최신 값이 유효하다(이전 값은 감사로그 before에 남는다).
  measureFai(actor: ActorContext, id: string, v: string | undefined, dto: FaiMeasureDto) {
    return this.mutate("fai", actor, id, v, "DRAFT", async (_tx, row) => {
      const def = (row.snapshot as { characteristics: { characteristicCode: string; spec: Characteristic }[] }).characteristics.find((c) => c.characteristicCode === dto.characteristicCode);
      if (!def) throw new UnprocessableEntityException(`Characteristic ${dto.characteristicCode} is not in this inspection`);
      const value = { characteristicCode: dto.characteristicCode, numericValue: dto.numericValue, textValue: dto.textValue, booleanValue: dto.booleanValue };
      assertValueFits(def.spec, value);
      const entry = { ...value, result: judge(def.spec, value), measuredBy: actor.actorId, measuredAt: new Date().toISOString() };
      const list = row.measurements as { characteristicCode: string }[];
      return { data: { measurements: json([...list.filter((m) => m.characteristicCode !== dto.characteristicCode), entry]) }, action: "MEASURE", reason: dto.characteristicCode, change: { before: list.find((m) => m.characteristicCode === dto.characteristicCode) ?? null, after: entry } };
    });
  }
  // 불합격이 있을 때만 같은 회사 NCR을 연결할 수 있다.
  private async link(tx: Tx, actor: ActorContext, row: Row, dto: FaiSubmitDto) {
    if (dto.ncrId) {
      if (!(row.measurements as { result: string }[]).some((m) => m.result === "FAIL")) throw new UnprocessableEntityException("ncrId requires a failed characteristic");
      if (!(await tx.nonconformance.findFirst({ where: { id: dto.ncrId, companyCode: actor.companyCode }, select: { id: true } }))) throw new UnprocessableEntityException("ncrId not found");
    }
    return { ncrId: dto.ncrId ?? row.ncrId, evidenceUri: dto.evidenceUri ?? row.evidenceUri };
  }
  submitFai(actor: ActorContext, id: string, v: string | undefined, dto: FaiSubmitDto) {
    return this.mutate("fai", actor, id, v, "DRAFT", async (tx, row) => {
      assertAllMeasured((row.snapshot as { characteristics: { characteristicCode: string }[] }).characteristics.map((c) => c.characteristicCode), new Set((row.measurements as { characteristicCode: string }[]).map((m) => m.characteristicCode)));
      return { data: { status: "SUBMITTED", submittedBy: actor.actorId, ...(await this.link(tx, actor, row, dto)) }, action: "SUBMIT", change: { before: { status: "DRAFT" }, after: { status: "SUBMITTED", ncrId: dto.ncrId ?? null } } };
    });
  }
  // 승인은 작성자가 아닌 승인자가, 전 특성 합격일 때만 한다.
  approveFai(actor: ActorContext, id: string, v?: string) {
    return this.mutate("fai", actor, id, v, "SUBMITTED", async (_tx, row) => {
      if (row.createdBy === actor.actorId) throw new ForbiddenException("Self approval is forbidden");
      assertAllPass(row.measurements);
      return { data: { status: "APPROVED", decidedBy: actor.actorId }, action: "APPROVE", change: { before: { status: "SUBMITTED" }, after: { status: "APPROVED" } } };
    });
  }
  rejectFai(actor: ActorContext, id: string, v: string | undefined, dto: FaiRejectDto) {
    return this.mutate("fai", actor, id, v, "SUBMITTED", async (tx, row) => {
      if (row.createdBy === actor.actorId) throw new ForbiddenException("Self rejection is forbidden"); // 판정은 작성자가 아닌 사람이(DEC-QMS-WEB-040)
      return { data: { status: "REJECTED", decidedBy: actor.actorId, rejectReason: dto.reason, ...(await this.link(tx, actor, row, dto)) }, action: "REJECT", reason: dto.reason, change: { before: { status: "SUBMITTED" }, after: { status: "REJECTED" } } };
    });
  }
}
