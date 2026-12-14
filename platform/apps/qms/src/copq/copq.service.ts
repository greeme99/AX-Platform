// 품질비용(COPQ, DEC-QMS-WEB-045): 표준 단가·비용 기록(추가 전용, 역분개)·월 매출·월 마감(입력자≠마감자)·집계·협력사 구상.
import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PlmProductClient } from "../plm/plm-product.client";
import { PrismaService } from "../prisma/prisma";
import { assertDifferentActor } from "../quality/quality.policy";
import type { ChargebackQueryDto, CopqEntryQueryDto, CopqRangeQueryDto, CopqRateQueryDto, CopqSuggestionQueryDto, CreateChargebackDto, CreateCopqEntryDto, CreateCopqRateDto, ReasonDto, RecoverChargebackDto, RevenueDto } from "./copq.dto";
import { applyRecovery, assertNotFuture, assertReversible, currentPeriod, ELEMENTS, monthlySummary, pareto, periodEnd, periodRange, resolveAmount, scopeKey } from "./copq.policy";

type Tx = Prisma.TransactionClient;
const D = Prisma.Decimal;
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const FAILURE = ["INTERNAL_FAILURE", "EXTERNAL_FAILURE"];
type Source = { productId?: string; supplierCode?: string; defectCode?: string; quantity?: Prisma.Decimal | null };

@Injectable()
export class CopqService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly plm: PlmProductClient) {}

  // ── 단가 ──
  listRates(actor: ActorContext, q: CopqRateQueryDto) {
    return this.prisma.copqRate.findMany({ where: { companyCode: actor.companyCode, kind: q.kind, productId: q.productId }, orderBy: [{ scopeKey: "asc" }, { effectiveFrom: "desc" }], take: 500 });
  }
  async createRate(actor: ActorContext, dto: CreateCopqRateDto) {
    if ((dto.kind === "PRODUCT_UNIT") !== Boolean(dto.productId)) throw new UnprocessableEntityException("productId is required for PRODUCT_UNIT and not allowed for LABOR_HOUR");
    if (dto.productId) await this.plm.assertProduct(actor.companyCode, dto.productId);
    const effectiveFrom = new Date(`${dto.effectiveFrom}T00:00:00Z`);
    if (Number.isNaN(effectiveFrom.getTime())) throw new UnprocessableEntityException("effectiveFrom must be a date");
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.copqRate.create({ data: { id: uuidv7(), companyCode: actor.companyCode, kind: dto.kind, productId: dto.productId, scopeKey: scopeKey(dto.kind, dto.productId), amount: dto.amount, effectiveFrom, createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`A ${dto.kind} rate effective ${dto.effectiveFrom} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", "CopqRate", row.id, undefined, tx, { after: { kind: dto.kind, productId: dto.productId ?? null, amount: dto.amount, effectiveFrom: dto.effectiveFrom } });
      return row;
    });
  }
  private rateFor(db: Tx | PrismaService, companyCode: string, kind: string, productId: string | undefined, period: string) {
    return db.copqRate.findFirst({ where: { companyCode, scopeKey: scopeKey(kind, kind === "PRODUCT_UNIT" ? productId : null), effectiveFrom: { lte: periodEnd(period) } }, orderBy: { effectiveFrom: "desc" } });
  }

  // ── 월 상태 ──
  // 월 행을 만들거나 잠근다(FOR UPDATE). 마감과 기록이 같은 행에서 직렬화된다.
  private async lockPeriod(tx: Tx, companyCode: string, period: string) {
    await tx.copqPeriod.upsert({ where: { companyCode_period: { companyCode, period } }, create: { id: uuidv7(), companyCode, period }, update: {} });
    const [row] = await tx.$queryRaw<{ id: string; status: string; version: number }[]>`SELECT id, status, version FROM qms.copq_periods WHERE company_code = ${companyCode} AND period = ${period} FOR UPDATE`;
    if (row.status === "CLOSED") throw new ConflictException(`Period ${period} is closed`);
    return row;
  }
  listPeriods(actor: ActorContext, q: CopqRangeQueryDto) {
    const months = periodRange(q.from, q.to);
    return this.prisma.copqPeriod.findMany({ where: { companyCode: actor.companyCode, period: { in: months } }, orderBy: { period: "asc" } });
  }
  async setRevenue(actor: ActorContext, period: string, dto: RevenueDto) {
    assertNotFuture(period);
    return this.prisma.$transaction(async (tx) => {
      await this.lockPeriod(tx, actor.companyCode, period);
      const before = await tx.copqPeriod.findUniqueOrThrow({ where: { companyCode_period: { companyCode: actor.companyCode, period } } });
      const row = await tx.copqPeriod.update({ where: { id: before.id }, data: { revenue: dto.revenue, version: { increment: 1 } } });
      await this.platform.audit(actor, "SET_REVENUE", "CopqPeriod", row.id, period, tx, { before: { revenue: before.revenue?.toString() ?? null }, after: { revenue: dto.revenue } });
      return row;
    });
  }
  // 마감: 승인자, 그 달에 기록을 입력한 사람은 마감할 수 없다(직무분리). 마감은 되돌리지 않는다.
  // ponytail: 마감 해제(재오픈) 없음 — 마감 후 정정은 다음 달 역분개. 필요하면 별도 승인 흐름으로 추가.
  async closePeriod(actor: ActorContext, period: string, rawVersion?: string) {
    if (period >= currentPeriod()) throw new UnprocessableEntityException(`Period ${period} has not ended`);
    const expected = rawVersion === undefined ? undefined : parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockPeriod(tx, actor.companyCode, period);
      if (expected !== undefined && locked.version !== expected) throw new ConflictException("Version conflict");
      const mine = await tx.copqEntry.count({ where: { companyCode: actor.companyCode, period, createdBy: actor.actorId } });
      if (mine) throw new ForbiddenException("The closer must not have entered costs for this period");
      const row = await tx.copqPeriod.update({ where: { id: locked.id }, data: { status: "CLOSED", closedBy: actor.actorId, closedAt: new Date(), version: { increment: 1 } } });
      const totals = await tx.copqEntry.aggregate({ where: { companyCode: actor.companyCode, period }, _sum: { amount: true }, _count: { _all: true } });
      await this.platform.audit(actor, "CLOSE", "CopqPeriod", row.id, period, tx, { before: { status: "OPEN" }, after: { status: "CLOSED", entries: totals._count._all, total: totals._sum.amount?.toString() ?? "0" } });
      return row;
    });
  }

  // ── 비용 기록 ──
  listEntries(actor: ActorContext, q: CopqEntryQueryDto) {
    return this.prisma.copqEntry.findMany({ where: { companyCode: actor.companyCode, period: q.period, sourceType: q.sourceType, sourceId: q.sourceId, supplierCode: q.supplierCode }, orderBy: { createdAt: "desc" }, take: 500 });
  }
  // 출처 확인과 기본값(제품·협력사·불량 코드). NCR은 연결된 검사 Lot의 제품·협력사를 쓴다.
  private async source(db: Tx | PrismaService, companyCode: string, type: string, id?: string): Promise<Source> {
    if (type === "NONE") { if (id) throw new UnprocessableEntityException("sourceId is not allowed for NONE"); return {}; }
    if (!id) throw new UnprocessableEntityException(`sourceId is required for ${type}`);
    const missing = () => new UnprocessableEntityException(`${type} ${id} not found`);
    switch (type) {
      case "NCR": {
        const n = await db.nonconformance.findFirst({ where: { id, companyCode } });
        if (!n) throw missing();
        const lot = n.inspectionLotId ? await db.inspectionLot.findFirst({ where: { id: n.inspectionLotId, companyCode } }) : null;
        return { productId: lot?.productId, supplierCode: lot?.supplierCode ?? undefined, defectCode: n.defectCodes[0], quantity: n.quantity };
      }
      case "COMPLAINT": {
        const c = await db.complaint.findFirst({ where: { id, companyCode } });
        if (!c) throw missing();
        return { productId: c.productId ?? undefined, defectCode: c.defectCodes[0], quantity: c.quantity };
      }
      case "SCAR": {
        const s = await db.scar.findFirst({ where: { id, companyCode } });
        if (!s) throw missing();
        return { supplierCode: s.supplierCode };
      }
      default: {
        const l = await db.inspectionLot.findFirst({ where: { id, companyCode } });
        if (!l) throw missing();
        return { productId: l.productId, supplierCode: l.supplierCode ?? undefined };
      }
    }
  }

  async createEntry(actor: ActorContext, dto: CreateCopqEntryDto) {
    assertNotFuture(dto.period);
    const src = await this.source(this.prisma, actor.companyCode, dto.sourceType, dto.sourceId);
    const productId = dto.productId ?? src.productId;
    const { amount: manual, rateKind } = resolveAmount({ ...dto, productId });
    return this.prisma.$transaction(async (tx) => {
      await this.lockPeriod(tx, actor.companyCode, dto.period);
      let amount = manual !== undefined ? new D(manual) : undefined;
      let rateId: string | undefined;
      if (rateKind) {
        const rate = await this.rateFor(tx, actor.companyCode, rateKind, productId, dto.period);
        if (!rate) throw new UnprocessableEntityException(`No ${rateKind} rate effective by ${dto.period}`);
        const priced = rate.amount.mul(rateKind === "PRODUCT_UNIT" ? dto.quantity! : dto.hours!).toDecimalPlaces(2);
        if (priced.lte(0)) throw new UnprocessableEntityException("Computed amount must be positive");
        amount = priced; rateId = rate.id;
      }
      const row = await tx.copqEntry.create({ data: {
        id: uuidv7(), companyCode: actor.companyCode, period: dto.period, category: ELEMENTS[dto.element], element: dto.element, amount: amount!, quantity: dto.quantity, hours: dto.hours, basis: dto.basis, rateId,
        sourceType: dto.sourceType, sourceId: dto.sourceId, productId, defectCode: dto.defectCode ?? src.defectCode, supplierCode: dto.supplierCode ?? src.supplierCode, memo: dto.memo, createdBy: actor.actorId,
      } });
      await this.platform.audit(actor, "CREATE", "CopqEntry", row.id, undefined, tx, { after: { period: row.period, element: row.element, amount: row.amount.toString(), basis: row.basis, sourceType: row.sourceType, sourceId: row.sourceId } });
      return row;
    });
  }

  // 역분개: 원 기록의 달이 열려 있으면 그 달, 마감됐으면 현재 달에 -원 금액으로 기록한다. 원 기록당 1회.
  async reverseEntry(actor: ActorContext, id: string, dto: ReasonDto) {
    return this.prisma.$transaction(async (tx) => {
      const orig = await tx.copqEntry.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!orig) throw new NotFoundException("CopqEntry not found");
      assertReversible(orig);
      const origPeriod = await tx.copqPeriod.findUnique({ where: { companyCode_period: { companyCode: actor.companyCode, period: orig.period } } });
      const period = origPeriod?.status === "CLOSED" ? currentPeriod() : orig.period;
      await this.lockPeriod(tx, actor.companyCode, period);
      const row = await tx.copqEntry.create({ data: {
        id: uuidv7(), companyCode: actor.companyCode, period, category: orig.category, element: orig.element, amount: orig.amount.neg(), quantity: orig.quantity?.neg(), hours: orig.hours?.neg(), basis: orig.basis, rateId: orig.rateId,
        sourceType: orig.sourceType, sourceId: orig.sourceId, productId: orig.productId, defectCode: orig.defectCode, supplierCode: orig.supplierCode, memo: dto.reason, reversesId: orig.id, createdBy: actor.actorId,
      } }).catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException("CopqEntry is already reversed") : error; });
      await this.platform.audit(actor, "REVERSE", "CopqEntry", orig.id, dto.reason, tx, { after: { reversalId: row.id, period, amount: row.amount.toString() } });
      return row;
    });
  }

  // 출처 수량 × 현재 월 제품 단가 추정액(기록하지 않는다). 단가·수량·제품이 없으면 amount null.
  async suggestion(actor: ActorContext, q: CopqSuggestionQueryDto) {
    const src = await this.source(this.prisma, actor.companyCode, q.sourceType, q.sourceId);
    const period = currentPeriod();
    const rate = src.productId ? await this.rateFor(this.prisma, actor.companyCode, "PRODUCT_UNIT", src.productId, period) : null;
    const quantity = src.quantity ?? null;
    return {
      sourceType: q.sourceType, sourceId: q.sourceId, period, element: q.sourceType === "NCR" ? "SCRAP" : "WARRANTY",
      productId: src.productId ?? null, supplierCode: src.supplierCode ?? null, defectCode: src.defectCode ?? null,
      quantity: quantity?.toString() ?? null, unitRate: rate?.amount.toString() ?? null, rateId: rate?.id ?? null,
      amount: rate && quantity ? rate.amount.mul(quantity).toDecimalPlaces(2).toString() : null,
    };
  }

  // ── 집계 ──
  async summary(actor: ActorContext, q: CopqRangeQueryDto) {
    const months = periodRange(q.from, q.to);
    const where = { companyCode: actor.companyCode, period: { in: months } };
    const [byCategory, periods, failures] = await Promise.all([
      this.prisma.copqEntry.groupBy({ by: ["period", "category"], where, _sum: { amount: true } }),
      this.prisma.copqPeriod.findMany({ where, select: { period: true, revenue: true, status: true } }),
      this.prisma.copqEntry.findMany({ where: { ...where, category: { in: FAILURE } }, select: { productId: true, defectCode: true, supplierCode: true, amount: true }, take: 50_000 }),
    ]);
    const rows = byCategory.map((r) => ({ period: r.period, category: r.category, amount: Number(r._sum.amount ?? 0) }));
    const f = failures.map((r) => ({ ...r, amount: Number(r.amount) }));
    return {
      from: months[0], to: months[months.length - 1],
      months: monthlySummary(months, rows, periods.map((p) => ({ period: p.period, status: p.status, revenue: p.revenue === null ? null : Number(p.revenue) }))),
      pareto: { products: pareto(f.map((r) => ({ key: r.productId, amount: r.amount }))), defects: pareto(f.map((r) => ({ key: r.defectCode, amount: r.amount }))), suppliers: pareto(f.map((r) => ({ key: r.supplierCode, amount: r.amount }))) },
    };
  }
  // 협력사별 귀책 실패 비용·구상(평가표용). 기간은 월 단위(from·to가 걸친 달).
  async supplierCosts(companyCode: string, start: Date, end: Date) {
    const months = { gte: currentPeriod(start), lte: currentPeriod(new Date(end.getTime() - 1)) };
    const [costs, charges] = await Promise.all([
      this.prisma.copqEntry.groupBy({ by: ["supplierCode"], where: { companyCode, supplierCode: { not: null }, category: { in: FAILURE }, period: months }, _sum: { amount: true } }),
      this.prisma.supplierChargeback.groupBy({ by: ["supplierCode"], where: { companyCode, period: months, status: { not: "WAIVED" } }, _sum: { claimedAmount: true, recoveredAmount: true } }),
    ]);
    const out = new Map<string, { copqAmount: number; chargebackClaimed: number; chargebackRecovered: number }>();
    const get = (k: string) => out.get(k) ?? out.set(k, { copqAmount: 0, chargebackClaimed: 0, chargebackRecovered: 0 }).get(k)!;
    for (const c of costs) get(c.supplierCode!).copqAmount = Number(c._sum.amount ?? 0);
    for (const c of charges) Object.assign(get(c.supplierCode), { chargebackClaimed: Number(c._sum.claimedAmount ?? 0), chargebackRecovered: Number(c._sum.recoveredAmount ?? 0) });
    return out;
  }

  // ── 협력사 구상 ──
  listChargebacks(actor: ActorContext, q: ChargebackQueryDto) {
    return this.prisma.supplierChargeback.findMany({ where: { companyCode: actor.companyCode, status: q.status, supplierCode: q.supplierCode }, orderBy: { createdAt: "desc" }, take: 500 });
  }
  async createChargeback(actor: ActorContext, dto: CreateChargebackDto) {
    assertNotFuture(dto.period);
    if (dto.scarId) {
      const scar = await this.prisma.scar.findFirst({ where: { id: dto.scarId, companyCode: actor.companyCode } });
      if (!scar) throw new UnprocessableEntityException(`SCAR ${dto.scarId} not found`);
      if (scar.supplierCode !== dto.supplierCode) throw new UnprocessableEntityException(`SCAR belongs to supplier ${scar.supplierCode}`);
    }
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.supplierChargeback.create({ data: { id: uuidv7(), companyCode: actor.companyCode, supplierCode: dto.supplierCode, scarId: dto.scarId, period: dto.period, claimedAmount: dto.claimedAmount, memo: dto.memo, createdBy: actor.actorId } });
      await this.platform.audit(actor, "CREATE", "SupplierChargeback", row.id, undefined, tx, { after: { supplierCode: dto.supplierCode, scarId: dto.scarId ?? null, period: dto.period, claimedAmount: dto.claimedAmount } });
      return row;
    });
  }
  private async mutateChargeback(actor: ActorContext, id: string, rawVersion: string | undefined, fn: (row: Prisma.SupplierChargebackGetPayload<object>) => { data: Prisma.SupplierChargebackUpdateManyMutationInput; action: string; reason?: string; change: { before?: unknown; after?: unknown } }) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.supplierChargeback.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!row) throw new NotFoundException("SupplierChargeback not found");
      if (row.status !== "OPEN") throw new ConflictException(`SupplierChargeback is ${row.status}, expected OPEN`);
      if (row.version !== expected) throw new ConflictException("Version conflict");
      const { data, action, reason, change } = fn(row);
      const result = await tx.supplierChargeback.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, action, "SupplierChargeback", id, reason, tx, change);
      return tx.supplierChargeback.findUniqueOrThrow({ where: { id } });
    });
  }
  recover(actor: ActorContext, id: string, v: string | undefined, dto: RecoverChargebackDto) {
    return this.mutateChargeback(actor, id, v, (row) => {
      const { recovered, settled } = applyRecovery(Number(row.claimedAmount), Number(row.recoveredAmount), dto.amount);
      return { data: { recoveredAmount: recovered, ...(settled ? { status: "SETTLED", settledBy: actor.actorId, settledAt: new Date() } : {}) }, action: "RECOVER", change: { before: { recoveredAmount: row.recoveredAmount.toString() }, after: { recoveredAmount: recovered, status: settled ? "SETTLED" : "OPEN" } } };
    });
  }
  waive(actor: ActorContext, id: string, v: string | undefined, dto: ReasonDto) {
    return this.mutateChargeback(actor, id, v, (row) => {
      assertDifferentActor(actor.actorId, row.createdBy, "waiver");
      return { data: { status: "WAIVED", waiveReason: dto.reason, settledBy: actor.actorId, settledAt: new Date() }, action: "WAIVE", reason: dto.reason, change: { before: { status: "OPEN" }, after: { status: "WAIVED" } } };
    });
  }
}
