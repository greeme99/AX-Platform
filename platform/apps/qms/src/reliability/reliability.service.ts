// 제품 신뢰성 시험 계획(개정식 승인)·시험 결과(추가 전용, 불합격 시 NCR 연계)·주기 도래·고장 Pareto(P12, DEC-QMS-WEB-038).
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { DefectService } from "../defect/defect.service";
import { PlmProductClient } from "../plm/plm-product.client";
import { PrismaService } from "../prisma/prisma";
import { assertDifferentActor } from "../quality/quality.policy";
import type { CreateReliabilityPlanDto, CreateReliabilityResultDto, FailureParetoQueryDto, RejectReliabilityPlanDto, ReliabilityDueQueryDto, ReliabilityPlanQueryDto, UpdateReliabilityPlanDto, CreateFieldFailureDto, FieldFailureQueryDto, FieldStatsQueryDto, WeibullQueryDto } from "./reliability.dto";
import { assertUniqueItems, dueState, judgeReliability, nextDueAt, pareto, type Failure, type PlanItem, totalFailures, assertFailedAtNotFuture, fieldStats, STATS_MAX_FAILURES, weibullFit } from "./reliability.policy";

type Tx = Prisma.TransactionClient;
type Plan = Prisma.ReliabilityPlanGetPayload<object>;
const json = (value: unknown) => value as Prisma.InputJsonValue;
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

// ACTIVE 계획의 항목별 마지막 시험일·다음 예정일·dueState를 붙인다. ACTIVE가 아니면 주기 필드 없이 돌려준다.
export async function withDue(prisma: PrismaService | Tx, plans: Plan[], now: Date) {
  const active = plans.filter((p) => p.status === "ACTIVE" && p.approvedAt);
  const last = new Map<string, Date>();
  if (active.length) {
    const groups = await prisma.reliabilityTestResult.groupBy({ by: ["planId", "itemNo"], where: { planId: { in: active.map((p) => p.id) } }, _max: { testedAt: true } });
    for (const g of groups) if (g._max.testedAt) last.set(`${g.planId}:${g.itemNo}`, g._max.testedAt);
  }
  return plans.map((p) => {
    if (p.status !== "ACTIVE" || !p.approvedAt) return p;
    const items = (p.items as unknown as PlanItem[]).map((i) => {
      const lastTestedAt = last.get(`${p.id}:${i.itemNo}`) ?? null;
      const due = nextDueAt(lastTestedAt, p.approvedAt!, i.intervalDays);
      return { ...i, lastTestedAt, nextDueAt: due, dueState: dueState(due, now) };
    });
    return { ...p, items };
  });
}

// 기간 끝이 날짜만(YYYY-MM-DD)이면 그날 23:59:59.999(UTC)까지 포함한다.
const endOf = (to: string) => new Date(new Date(to).getTime() + (/^\d{4}-\d{2}-\d{2}$/.test(to) ? 86_400_000 - 1 : 0));

// 회사의 ACTIVE 계획 항목을 평탄화한 도래·초과 목록(일일 요약에서도 쓴다). 예정일 오름차순.
// ponytail: 회사당 ACTIVE 계획 500건까지(초과 시 요약 초과 건수가 적게 잡힘), 넘으면 SQL 집계로 전환.
export async function loadDue(prisma: PrismaService, companyCode: string, now: Date, productId?: string) {
  const plans = await prisma.reliabilityPlan.findMany({ where: { companyCode, status: "ACTIVE", productId }, take: 500 });
  const rows = (await withDue(prisma, plans, now)).flatMap((p) => (p.items as unknown as { itemNo: string; testType: string; name: string; intervalDays: number; lastTestedAt: Date | null; nextDueAt: Date; dueState: string }[])
    .map((i) => ({ planId: p.id, planNo: p.planNo, revision: p.revision, productId: p.productId, itemNo: i.itemNo, testType: i.testType, name: i.name, intervalDays: i.intervalDays, lastTestedAt: i.lastTestedAt, nextDueAt: i.nextDueAt, dueState: i.dueState })));
  return rows.filter((r) => r.dueState !== "OK").sort((a, b) => a.nextDueAt.getTime() - b.nextDueAt.getTime());
}

@Injectable()
export class ReliabilityService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly plm: PlmProductClient, private readonly defects: DefectService) {}

  private async get(actor: ActorContext, id: string, db: Tx | PrismaService = this.prisma) {
    const row = await db.reliabilityPlan.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("ReliabilityPlan not found");
    return row;
  }
  private async view(actor: ActorContext, id: string) { return (await withDue(this.prisma, [await this.get(actor, id)], new Date()))[0]; }

  async list(actor: ActorContext, q: ReliabilityPlanQueryDto) {
    const rows = await this.prisma.reliabilityPlan.findMany({ where: { companyCode: actor.companyCode, status: q.status, productId: q.productId }, orderBy: { createdAt: "desc" }, take: 200 });
    return withDue(this.prisma, rows, new Date());
  }
  getPlan(actor: ActorContext, id: string) { return this.view(actor, id); }

  async create(actor: ActorContext, dto: CreateReliabilityPlanDto) {
    assertUniqueItems(dto.items);
    await this.plm.assertProduct(actor.companyCode, dto.productId);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.reliabilityPlan.create({ data: { id: uuidv7(), companyCode: actor.companyCode, planNo: dto.planNo, revision: dto.revision, productId: dto.productId, items: json(dto.items), createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`ReliabilityPlan ${dto.planNo}/${dto.revision} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", "ReliabilityPlan", row.id, dto.planNo, tx, { after: { planNo: dto.planNo, revision: dto.revision, productId: dto.productId, items: dto.items.length } });
      return row;
    });
  }

  // 같은 제품의 승인·활성화를 직렬화(advisory lock)한 뒤 상태·버전을 확인하고 갱신·감사로그를 남긴다(ACTIVE 이중화 방지).
  private async mutate(actor: ActorContext, id: string, rawVersion: string | undefined, expect: string, fn: (tx: Tx, row: Plan) => Promise<{ data: Prisma.ReliabilityPlanUpdateManyMutationInput; action: string; reason?: string; change?: { before?: unknown; after?: unknown } }>) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const first = await this.get(actor, id, tx);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`reliability:${actor.companyCode}:${first.productId}`}))`;
      const row = await this.get(actor, id, tx);
      if (row.status !== expect) throw new ConflictException(`ReliabilityPlan is ${row.status}, expected ${expect}`);
      if (row.version !== expected) throw new ConflictException("Version conflict");
      const { data, action, reason, change } = await fn(tx, row);
      const result = await tx.reliabilityPlan.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, action, "ReliabilityPlan", id, reason, tx, change);
      return this.get(actor, id, tx);
    });
  }

  update(actor: ActorContext, id: string, v: string | undefined, dto: UpdateReliabilityPlanDto) {
    assertUniqueItems(dto.items);
    return this.mutate(actor, id, v, "DRAFT", async () => ({ data: { items: json(dto.items) }, action: "UPDATE", change: { after: { items: dto.items.length } } }));
  }
  submit(actor: ActorContext, id: string, v?: string) {
    return this.mutate(actor, id, v, "DRAFT", async () => ({ data: { status: "PENDING_APPROVAL" }, action: "SUBMIT", change: { before: { status: "DRAFT" }, after: { status: "PENDING_APPROVAL" } } }));
  }
  // 승인: 작성자 아님 → ACTIVE, 같은 제품의 이전 ACTIVE는 SUPERSEDED.
  approve(actor: ActorContext, id: string, v?: string) {
    return this.mutate(actor, id, v, "PENDING_APPROVAL", async (tx, row) => {
      assertDifferentActor(actor.actorId, row.createdBy, "approval");
      const old = await tx.reliabilityPlan.findMany({ where: { companyCode: actor.companyCode, productId: row.productId, status: "ACTIVE", id: { not: row.id } }, select: { id: true, revision: true } });
      for (const o of old) {
        await tx.reliabilityPlan.updateMany({ where: { id: o.id }, data: { status: "SUPERSEDED", version: { increment: 1 } } });
        await this.platform.audit(actor, "SUPERSEDE", "ReliabilityPlan", o.id, `superseded by ${row.revision}`, tx, { before: { status: "ACTIVE" }, after: { status: "SUPERSEDED" } });
      }
      return { data: { status: "ACTIVE", approvedBy: actor.actorId, approvedAt: new Date() }, action: "ACTIVATE", change: { before: { status: "PENDING_APPROVAL" }, after: { status: "ACTIVE", superseded: old.map((o) => o.revision) } } };
    });
  }
  reject(actor: ActorContext, id: string, v: string | undefined, dto: RejectReliabilityPlanDto) {
    return this.mutate(actor, id, v, "PENDING_APPROVAL", async () => ({ data: { status: "REJECTED", rejectReason: dto.reason }, action: "REJECT", reason: dto.reason, change: { before: { status: "PENDING_APPROVAL" }, after: { status: "REJECTED" } } }));
  }

  // 결과 등록(추가 전용): ACTIVE 계획만, 활성 불량 코드만. 고장 수 > 허용이면 FAIL + 같은 트랜잭션에서 NCR 발행·연결.
  async addResult(actor: ActorContext, planId: string, dto: CreateReliabilityResultDto) {
    const testedAt = dto.testedAt ? new Date(dto.testedAt) : new Date();
    if (testedAt.getTime() > Date.now() + 300_000) throw new UnprocessableEntityException("testedAt cannot be in the future");
    const failures: Failure[] = dto.failures.map((f) => ({ defectCode: f.defectCode, count: f.count }));
    const total = totalFailures(failures, dto.sampleSize);
    await this.defects.assertCodes(actor.companyCode, { defectCodes: failures.map((f) => f.defectCode) }); // 비활성·미등록 코드 422
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM qms.reliability_plans WHERE id = ${planId}::uuid AND company_code = ${actor.companyCode} FOR SHARE`; // 결과 등록 중 SUPERSEDED 전환 방지
      const plan = await this.get(actor, planId, tx);
      if (plan.status !== "ACTIVE") throw new ConflictException(`ReliabilityPlan is ${plan.status}, expected ACTIVE`);
      const item = (plan.items as unknown as PlanItem[]).find((i) => i.itemNo === dto.itemNo);
      if (!item) throw new UnprocessableEntityException(`itemNo ${dto.itemNo} is not in this plan`);
      const verdict = judgeReliability(total, item.allowedFailures);
      let ncrId: string | undefined;
      if (verdict === "FAIL") {
        ncrId = uuidv7();
        // sourceType RELIABILITY: 신뢰성 시험 불합격 출처. 설명은 서버 고정 문구(사용자 입력 비포함, 항목 번호만).
        await tx.nonconformance.create({ data: { id: ncrId, companyCode: actor.companyCode, sourceType: "RELIABILITY", severity: "MAJOR", description: `신뢰성 시험 불합격: 계획 ${plan.planNo}/${plan.revision} 항목 ${item.itemNo}, 시료 ${dto.sampleSize}, 고장 ${total} (허용 ${item.allowedFailures})`, affectedReference: { sourceSystem: "PLM", referenceType: "Part", referenceId: plan.productId }, defectCodes: failures.map((f) => f.defectCode), quantity: total, raisedBy: actor.actorId } });
        await this.platform.audit(actor, "CREATE", "Nonconformance", ncrId, `reliability ${plan.planNo}/${item.itemNo}`, tx);
        await this.platform.event("com.ax.qms.nonconformance.raised.v1", { nonconformanceId: ncrId, companyCode: actor.companyCode }, tx);
      }
      const row = await tx.reliabilityTestResult.create({ data: { id: uuidv7(), companyCode: actor.companyCode, planId, productId: plan.productId, itemNo: item.itemNo, testType: item.testType, itemName: item.name, allowedFailures: item.allowedFailures, testedAt, sampleSize: dto.sampleSize, failures: json(failures), totalFailures: total, verdict, ncrId, createdBy: actor.actorId } });
      await this.platform.audit(actor, "CREATE", "ReliabilityTestResult", row.id, `${plan.planNo}/${item.itemNo} ${verdict}`, tx, { after: { itemNo: item.itemNo, sampleSize: dto.sampleSize, totalFailures: total, verdict, ncrId: ncrId ?? null } });
      return row;
    });
  }
  async listResults(actor: ActorContext, planId: string) {
    await this.get(actor, planId);
    return this.prisma.reliabilityTestResult.findMany({ where: { companyCode: actor.companyCode, planId }, orderBy: [{ testedAt: "desc" }, { createdAt: "desc" }], take: 500 });
  }

  due(actor: ActorContext, q: ReliabilityDueQueryDto) { return loadDue(this.prisma, actor.companyCode, new Date(), q.productId); }

  // 기간·제품 내 결과의 고장 코드별 건수. ponytail: 최근 5000건까지 메모리 집계, 초과 시 SQL jsonb 집계로 전환.
  async failurePareto(actor: ActorContext, q: FailureParetoQueryDto) {
    const rows = await this.prisma.reliabilityTestResult.findMany({ where: { companyCode: actor.companyCode, productId: q.productId, testedAt: { gte: q.from ? new Date(q.from) : undefined, lte: q.to ? endOf(q.to) : undefined } }, select: { failures: true }, orderBy: { testedAt: "desc" }, take: 5000 });
    const items = pareto(rows.map((r) => ({ failures: r.failures as unknown as Failure[] })));
    return { productId: q.productId ?? null, from: q.from ?? null, to: q.to ?? null, resultCount: rows.length, totalFailures: items.reduce((s, i) => s + i.count, 0), items };
  }

  // DEC-QMS-WEB-055-1. 현장 고장 등록(추가 전용). 제품은 PLM 활성 제품, 불량 코드는 활성 DEFECT 카탈로그, NCR·불만은 같은 회사 건이어야 한다(422).
  async createFieldFailure(actor: ActorContext, dto: CreateFieldFailureDto) {
    const failedAt = new Date(dto.failedAt);
    assertFailedAtNotFuture(failedAt, new Date());
    await this.plm.assertProduct(actor.companyCode, dto.productId);
    if (dto.defectCode) await this.defects.assertCodes(actor.companyCode, { defectCodes: [dto.defectCode] });
    if (dto.ncrId && !(await this.prisma.nonconformance.findFirst({ where: { id: dto.ncrId, companyCode: actor.companyCode }, select: { id: true } }))) throw new UnprocessableEntityException("ncrId does not match any NCR of this company");
    if (dto.complaintId && !(await this.prisma.complaint.findFirst({ where: { id: dto.complaintId, companyCode: actor.companyCode }, select: { id: true } }))) throw new UnprocessableEntityException("complaintId does not match any complaint of this company");
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.fieldFailure.create({ data: { id: uuidv7(), companyCode: actor.companyCode, productId: dto.productId, serialNo: dto.serialNo, failedAt, operatingHours: dto.operatingHours, repairMinutes: dto.repairMinutes, defectCode: dto.defectCode, ncrId: dto.ncrId, complaintId: dto.complaintId, note: dto.note, createdBy: actor.actorId } });
      await this.platform.audit(actor, "CREATE", "FieldFailure", row.id, `${dto.serialNo}`, tx, { after: { productId: dto.productId, operatingHours: dto.operatingHours, defectCode: dto.defectCode } });
      return row;
    });
  }

  // 고장 시각 내림차순 최대 200건. 기간 끝이 날짜만이면 그날 끝까지 포함한다.
  async listFieldFailures(actor: ActorContext, q: FieldFailureQueryDto) {
    return this.prisma.fieldFailure.findMany({ where: { companyCode: actor.companyCode, productId: q.productId, serialNo: q.serialNo, failedAt: { gte: q.from ? new Date(q.from) : undefined, lte: q.to ? endOf(q.to) : undefined } }, orderBy: [{ failedAt: "desc" }, { id: "desc" }], take: 200 });
  }

  // DEC-QMS-WEB-055-2. 제품·기간의 현장 고장으로 MTBF·고장률·FIT·MTTR을 계산한다. 총 가동시간은 호출자가 넣는다(보유 대수×기간 등, 서버는 모른다).
  async fieldStats(actor: ActorContext, q: FieldStatsQueryDto) {
    const rows = await this.prisma.fieldFailure.findMany({ where: { companyCode: actor.companyCode, productId: q.productId, failedAt: { gte: q.from ? new Date(q.from) : undefined, lte: q.to ? endOf(q.to) : undefined } }, select: { repairMinutes: true, defectCode: true }, take: STATS_MAX_FAILURES + 1 });
    if (rows.length > STATS_MAX_FAILURES) throw new UnprocessableEntityException(`More than ${STATS_MAX_FAILURES} failures in range; narrow from/to`);
    return { productId: q.productId, from: q.from ?? null, to: q.to ?? null, totalOperatingHours: q.totalOperatingHours, ...fieldStats(rows, q.totalOperatingHours) };
  }

  // DEC-QMS-WEB-055-3. 제품·기간 현장 고장의 고장 시점 누적 가동시간으로 와이블 형상(β)·척도(η)·B10 수명을 구한다(읽기 전용).
  async weibull(actor: ActorContext, q: WeibullQueryDto) {
    const rows = await this.prisma.fieldFailure.findMany({ where: { companyCode: actor.companyCode, productId: q.productId, failedAt: { gte: q.from ? new Date(q.from) : undefined, lte: q.to ? endOf(q.to) : undefined } }, select: { operatingHours: true }, take: STATS_MAX_FAILURES + 1 });
    if (rows.length > STATS_MAX_FAILURES) throw new UnprocessableEntityException(`More than ${STATS_MAX_FAILURES} failures in range; narrow from/to`);
    return { productId: q.productId, from: q.from ?? null, to: q.to ?? null, failureCount: rows.length, excludedZeroHours: rows.filter((r) => r.operatingHours <= 0).length, ...weibullFit(rows.map((r) => r.operatingHours)) };
  }
}
