// 설비 보전(DEC-QMS-WEB-053). 1단계: 설비 마스터·변경 이력(등록·조회·수정·상태 변경). 2단계: 예방보전 계획·작업지시(발행·시작·완료·취소).
// 모든 변경은 version 확인 + 감사로그 + append-only 이력. 계측기 참조는 같은 회사의 Equipment 존재 확인만 한다.
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { AssetQueryDto, AssetStatusDto, BreakdownQueryDto, CancelOrderDto, KpiQueryDto, CompleteOrderDto, CreateAssetDto, CreatePlanDto, OrderQueryDto, PlanQueryDto, RepairedDto, ReportBreakdownDto, UpdateAssetDto, VerifyBreakdownDto } from "./maintenance.dto";
import { computeKpi, kpiPeriod, assertOccurredAt, breakdownNoFor, downtimeMinutes, assertDoneOn, assertFirstDue, assertInstalledOn, assertStatusChange, nextDueAfter, orderNoFor } from "./maintenance.policy";

type Tx = Prisma.TransactionClient;
type Asset = Prisma.MaintenanceAssetGetPayload<object>;
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const LIST = { id: true, assetNo: true, name: true, line: true, location: true, status: true, version: true } as const;

@Injectable()
export class MaintenanceService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  list(actor: ActorContext, q: AssetQueryDto) {
    return this.prisma.maintenanceAsset.findMany({ where: { companyCode: actor.companyCode, status: q.status, line: q.line }, select: LIST, orderBy: { assetNo: "asc" }, take: 200 });
  }

  async get(actor: ActorContext, id: string, db: Tx | PrismaService = this.prisma) {
    const row = await db.maintenanceAsset.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("Asset not found");
    return row;
  }

  // 상세 + 최근 이력 200건(최근 순).
  async detail(actor: ActorContext, id: string) {
    const asset = await this.get(actor, id);
    const events = await this.prisma.maintenanceAssetEvent.findMany({ where: { assetId: id, companyCode: actor.companyCode }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 200 });
    return { ...asset, events };
  }

  private event(tx: Tx, actor: ActorContext, assetId: string, kind: string, extra: { fromStatus?: string; toStatus?: string; note?: string } = {}) {
    return tx.maintenanceAssetEvent.create({ data: { id: uuidv7(), companyCode: actor.companyCode, assetId, kind, createdBy: actor.actorId, ...extra } });
  }

  private async assertGauge(db: Tx | PrismaService, actor: ActorContext, id: string) {
    const found = await db.equipment.findFirst({ where: { id, companyCode: actor.companyCode }, select: { id: true } });
    if (!found) throw new UnprocessableEntityException("gaugeEquipmentId does not match any equipment of this company");
  }

  async create(actor: ActorContext, dto: CreateAssetDto) {
    const installed = dto.installedOn ? assertInstalledOn(dto.installedOn, new Date()) : undefined;
    return this.prisma.$transaction(async (tx) => {
      if (dto.gaugeEquipmentId) await this.assertGauge(tx, actor, dto.gaugeEquipmentId);
      const row = await tx.maintenanceAsset.create({ data: { id: uuidv7(), companyCode: actor.companyCode, assetNo: dto.assetNo, name: dto.name, line: dto.line, location: dto.location, gaugeEquipmentId: dto.gaugeEquipmentId, installedOn: installed, createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`Asset ${dto.assetNo} already exists`) : error; });
      await this.event(tx, actor, row.id, "REGISTERED", { toStatus: row.status });
      await this.platform.audit(actor, "CREATE", "MaintenanceAsset", row.id, `${dto.assetNo} ${dto.name}`, tx, { after: { line: dto.line ?? null, status: row.status } });
      return row;
    });
  }

  // 상태·버전을 확인하고 갱신한 뒤 이력·감사로그를 남기는 공통 경로.
  private mutate(actor: ActorContext, id: string, rawVersion: string | undefined, fn: (tx: Tx, row: Asset) => Promise<{ data: Prisma.MaintenanceAssetUpdateManyMutationInput & { gaugeEquipmentId?: string | null }; kind: string; action: string; note?: string; fromStatus?: string; toStatus?: string; change: { before?: unknown; after?: unknown } }>) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.get(actor, id, tx);
      if (row.status === "RETIRED") throw new ConflictException("A retired asset cannot be changed");
      const { data, kind, action, note, fromStatus, toStatus, change } = await fn(tx, row);
      const done = await tx.maintenanceAsset.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (done.count !== 1) throw new ConflictException("Version conflict");
      await this.event(tx, actor, id, kind, { fromStatus, toStatus, note });
      await this.platform.audit(actor, action, "MaintenanceAsset", id, note, tx, change);
      return this.get(actor, id, tx);
    });
  }

  update(actor: ActorContext, id: string, v: string | undefined, dto: UpdateAssetDto) {
    if (Object.values(dto).every((x) => x === undefined)) throw new BadRequestException("Nothing to update");
    return this.mutate(actor, id, v, async (tx, row) => {
      if (dto.gaugeEquipmentId) await this.assertGauge(tx, actor, dto.gaugeEquipmentId);
      const installed = dto.installedOn === undefined ? undefined : dto.installedOn === null ? null : assertInstalledOn(dto.installedOn, new Date());
      const data = { name: dto.name, line: dto.line, location: dto.location, gaugeEquipmentId: dto.gaugeEquipmentId, installedOn: installed };
      const changed = Object.entries(data).filter(([, x]) => x !== undefined).map(([k]) => k);
      return { data, kind: "UPDATED", action: "UPDATE", note: changed.join(","), change: { before: { name: row.name, line: row.line, location: row.location, gaugeEquipmentId: row.gaugeEquipmentId }, after: { changed } } };
    });
  }

  changeStatus(actor: ActorContext, id: string, v: string | undefined, dto: AssetStatusDto) {
    return this.mutate(actor, id, v, async (tx, row) => {
      assertStatusChange(row.status, dto.status, dto.reason);
      // 폐기하면 그 설비의 PM 계획은 중지하고 열린 작업지시는 취소한다.
      if (dto.status === "RETIRED") {
        await tx.maintenancePlan.updateMany({ where: { assetId: id, companyCode: actor.companyCode, status: "ACTIVE" }, data: { status: "INACTIVE", version: { increment: 1 } } });
        await tx.maintenanceOrder.updateMany({ where: { assetId: id, companyCode: actor.companyCode, status: { in: ["OPEN", "IN_PROGRESS"] } }, data: { status: "CANCELLED", note: "asset retired", version: { increment: 1 } } });
      }
      return { data: { status: dto.status }, kind: "STATUS_CHANGED", action: "CHANGE_STATUS", note: dto.reason, fromStatus: row.status, toStatus: dto.status, change: { before: { status: row.status }, after: { status: dto.status } } };
    });
  }

  // ---- 2단계: 예방보전 계획·작업지시
  listPlans(actor: ActorContext, q: PlanQueryDto) {
    return this.prisma.maintenancePlan.findMany({ where: { companyCode: actor.companyCode, assetId: q.assetId, status: q.status }, include: { asset: { select: { assetNo: true, name: true } } }, orderBy: [{ nextDueOn: "asc" }, { id: "asc" }], take: 200 });
  }

  async createPlan(actor: ActorContext, dto: CreatePlanDto) {
    const due = assertFirstDue(dto.firstDueOn, new Date());
    return this.prisma.$transaction(async (tx) => {
      const asset = await this.get(actor, dto.assetId, tx).catch(() => { throw new UnprocessableEntityException("assetId does not match any asset of this company"); });
      if (asset.status === "RETIRED") throw new ConflictException("A retired asset cannot get a plan");
      const row = await tx.maintenancePlan.create({ data: { id: uuidv7(), companyCode: actor.companyCode, assetId: asset.id, title: dto.title, instructions: dto.instructions, intervalDays: dto.intervalDays, nextDueOn: due, createdBy: actor.actorId } });
      await this.platform.audit(actor, "CREATE", "MaintenancePlan", row.id, `${asset.assetNo} ${dto.title}`, tx, { after: { intervalDays: dto.intervalDays, nextDueOn: dto.firstDueOn } });
      return row;
    });
  }

  async deactivatePlan(actor: ActorContext, id: string, rawVersion?: string) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const plan = await tx.maintenancePlan.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!plan) throw new NotFoundException("Plan not found");
      if (plan.status !== "ACTIVE") throw new ConflictException(`Plan is ${plan.status}`);
      const done = await tx.maintenancePlan.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { status: "INACTIVE", version: { increment: 1 } } });
      if (done.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, "DEACTIVATE", "MaintenancePlan", id, plan.title, tx, { before: { status: "ACTIVE" }, after: { status: "INACTIVE" } });
      return tx.maintenancePlan.findFirstOrThrow({ where: { id } });
    });
  }

  // 작업지시 발행: 활성 계획·열린 지시 없음·폐기되지 않은 설비. 계획 version으로 동시 발행을 한 건만 허용한다.
  async issueOrder(actor: ActorContext, planId: string, rawVersion?: string) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const plan = await tx.maintenancePlan.findFirst({ where: { id: planId, companyCode: actor.companyCode }, include: { asset: { select: { assetNo: true, status: true } } } });
      if (!plan) throw new NotFoundException("Plan not found");
      if (plan.status !== "ACTIVE") throw new ConflictException(`Plan is ${plan.status}`);
      if (plan.asset.status === "RETIRED") throw new ConflictException("A retired asset cannot get an order");
      if (await tx.maintenanceOrder.count({ where: { planId, status: { in: ["OPEN", "IN_PROGRESS"] } } })) throw new ConflictException("The plan already has an open order");
      const bumped = await tx.maintenancePlan.updateMany({ where: { id: planId, companyCode: actor.companyCode, version: expected }, data: { orderSeq: { increment: 1 }, version: { increment: 1 } } });
      if (bumped.count !== 1) throw new ConflictException("Version conflict");
      const orderNo = orderNoFor(plan.asset.assetNo, plan.orderSeq + 1);
      const order = await tx.maintenanceOrder.create({ data: { id: uuidv7(), companyCode: actor.companyCode, orderNo, planId, assetId: plan.assetId, dueOn: plan.nextDueOn, createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`Order ${orderNo} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", "MaintenanceOrder", order.id, orderNo, tx, { after: { planId, dueOn: plan.nextDueOn.toISOString().slice(0, 10) } });
      return order;
    });
  }

  listOrders(actor: ActorContext, q: OrderQueryDto) {
    const today = new Date(new Date().toISOString().slice(0, 10));
    const overdue = q.overdue === "true" ? { status: { in: ["OPEN", "IN_PROGRESS"] }, dueOn: { lt: today } } : q.overdue === "false" ? { NOT: { status: { in: ["OPEN", "IN_PROGRESS"] }, dueOn: { lt: today } } } : {};
    return this.prisma.maintenanceOrder.findMany({ where: { companyCode: actor.companyCode, assetId: q.assetId, ...(q.status ? { status: q.status } : {}), ...overdue }, include: { asset: { select: { assetNo: true, name: true } } }, orderBy: [{ dueOn: "asc" }, { orderNo: "asc" }], take: 200 });
  }

  async getOrder(actor: ActorContext, id: string, db: Tx | PrismaService = this.prisma) {
    const row = await db.maintenanceOrder.findFirst({ where: { id, companyCode: actor.companyCode }, include: { asset: { select: { assetNo: true, name: true } } } });
    if (!row) throw new NotFoundException("Order not found");
    return row;
  }

  private orderMutate(actor: ActorContext, id: string, rawVersion: string | undefined, allowed: string[], fn: (tx: Tx, row: Awaited<ReturnType<MaintenanceService["getOrder"]>>) => Promise<{ data: Prisma.MaintenanceOrderUpdateManyMutationInput; action: string; reason?: string; change: { before?: unknown; after?: unknown } }>) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.getOrder(actor, id, tx);
      if (!allowed.includes(row.status)) throw new ConflictException(`Order is ${row.status}`);
      const { data, action, reason, change } = await fn(tx, row);
      const done = await tx.maintenanceOrder.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (done.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, action, "MaintenanceOrder", id, reason, tx, change);
      return this.getOrder(actor, id, tx);
    });
  }

  startOrder(actor: ActorContext, id: string, v?: string) {
    return this.orderMutate(actor, id, v, ["OPEN"], async () => ({ data: { status: "IN_PROGRESS", startedAt: new Date(), startedBy: actor.actorId }, action: "START", change: { before: { status: "OPEN" }, after: { status: "IN_PROGRESS" } } }));
  }

  // 완료: 결과 OK|NG(NG는 note 필수). 계획의 마지막 실시일·다음 예정일을 갱신하고 설비 이력에 남긴다.
  completeOrder(actor: ActorContext, id: string, v: string | undefined, dto: CompleteOrderDto) {
    if (dto.result === "NG" && !dto.note) throw new UnprocessableEntityException("An NG result needs a note");
    const doneOn = dto.doneOn ? assertDoneOn(dto.doneOn, new Date()) : new Date(new Date().toISOString().slice(0, 10));
    return this.orderMutate(actor, id, v, ["IN_PROGRESS"], async (tx, row) => {
      const plan = await tx.maintenancePlan.findFirstOrThrow({ where: { id: row.planId } });
      await tx.maintenancePlan.update({ where: { id: plan.id }, data: { lastDoneOn: doneOn, nextDueOn: nextDueAfter(doneOn, plan.intervalDays), version: { increment: 1 } } });
      await this.event(tx, actor, row.assetId, "PM_DONE", { note: `${row.orderNo} ${dto.result}${dto.note ? ` ${dto.note}` : ""}`.slice(0, 2000) });
      return { data: { status: "DONE", completedAt: new Date(), completedBy: actor.actorId, doneOn, result: dto.result, note: dto.note }, action: "COMPLETE", reason: dto.result, change: { before: { status: "IN_PROGRESS" }, after: { status: "DONE", result: dto.result } } };
    });
  }

  cancelOrder(actor: ActorContext, id: string, v: string | undefined, dto: CancelOrderDto) {
    return this.orderMutate(actor, id, v, ["OPEN", "IN_PROGRESS"], async (_tx, row) => ({ data: { status: "CANCELLED", note: dto.reason }, action: "CANCEL", reason: dto.reason, change: { before: { status: row.status }, after: { status: "CANCELLED" } } }));
  }

  // ---- 3단계: 고장(사후) 보전
  listBreakdowns(actor: ActorContext, q: BreakdownQueryDto) {
    return this.prisma.maintenanceBreakdown.findMany({ where: { companyCode: actor.companyCode, assetId: q.assetId, status: q.status }, include: { asset: { select: { assetNo: true, name: true } } }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 200 });
  }

  async getBreakdown(actor: ActorContext, id: string, db: Tx | PrismaService = this.prisma) {
    const row = await db.maintenanceBreakdown.findFirst({ where: { id, companyCode: actor.companyCode }, include: { asset: { select: { assetNo: true, name: true } } } });
    if (!row) throw new NotFoundException("Breakdown not found");
    return row;
  }

  // NCR·CAPA는 같은 회사의 실존 ID만 참조로 받는다(자동 생성 없음).
  private async assertRefs(tx: Tx, actor: ActorContext, ncrId?: string, capaId?: string) {
    if (ncrId && !(await tx.nonconformance.findFirst({ where: { id: ncrId, companyCode: actor.companyCode }, select: { id: true } }))) throw new UnprocessableEntityException("ncrId does not match any NCR of this company");
    if (capaId && !(await tx.capa.findFirst({ where: { id: capaId, companyCode: actor.companyCode }, select: { id: true } }))) throw new UnprocessableEntityException("capaId does not match any CAPA of this company");
  }

  // 정지시켰던 설비를 되돌린다(이미 다른 상태면 건드리지 않는다).
  private async resumeAsset(tx: Tx, actor: ActorContext, assetId: string, note: string) {
    const done = await tx.maintenanceAsset.updateMany({ where: { id: assetId, companyCode: actor.companyCode, status: "STOPPED" }, data: { status: "RUNNING", version: { increment: 1 } } });
    if (done.count === 1) await this.event(tx, actor, assetId, "STATUS_CHANGED", { fromStatus: "STOPPED", toStatus: "RUNNING", note });
  }

  async reportBreakdown(actor: ActorContext, dto: ReportBreakdownDto) {
    const occurredAt = dto.occurredAt ? assertOccurredAt(dto.occurredAt, new Date()) : new Date();
    return this.prisma.$transaction(async (tx) => {
      const asset = await this.get(actor, dto.assetId, tx).catch(() => { throw new UnprocessableEntityException("assetId does not match any asset of this company"); });
      if (asset.status === "RETIRED") throw new ConflictException("A retired asset cannot get a breakdown");
      await this.assertRefs(tx, actor, dto.ncrId, dto.capaId);
      if (dto.stopsAsset) {
        const stopped = await tx.maintenanceAsset.updateMany({ where: { id: asset.id, companyCode: actor.companyCode, status: "RUNNING" }, data: { status: "STOPPED", version: { increment: 1 } } });
        if (stopped.count !== 1) throw new ConflictException("The asset is not RUNNING; report with stopsAsset=false");
      }
      const seq = (await tx.maintenanceBreakdown.count({ where: { assetId: asset.id } })) + 1;
      const breakdownNo = breakdownNoFor(asset.assetNo, seq);
      const row = await tx.maintenanceBreakdown.create({ data: { id: uuidv7(), companyCode: actor.companyCode, breakdownNo, assetId: asset.id, symptom: dto.symptom, occurredAt, stopsAsset: dto.stopsAsset, ncrId: dto.ncrId, capaId: dto.capaId, createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`Breakdown ${breakdownNo} already exists`) : error; });
      await this.event(tx, actor, asset.id, "BREAKDOWN", { note: `${breakdownNo} ${dto.symptom}`.slice(0, 2000) });
      if (dto.stopsAsset) await this.event(tx, actor, asset.id, "STATUS_CHANGED", { fromStatus: "RUNNING", toStatus: "STOPPED", note: breakdownNo });
      await this.platform.audit(actor, "CREATE", "MaintenanceBreakdown", row.id, breakdownNo, tx, { after: { stopsAsset: dto.stopsAsset, ncrId: dto.ncrId, capaId: dto.capaId } });
      await this.platform.event("com.ax.qms.maintenance-breakdown.reported.v1", { breakdownId: row.id, breakdownNo, companyCode: actor.companyCode }, tx);
      return row;
    });
  }

  private breakdownMutate(actor: ActorContext, id: string, rawVersion: string | undefined, allowed: string[], fn: (tx: Tx, row: Awaited<ReturnType<MaintenanceService["getBreakdown"]>>) => Promise<{ data: Prisma.MaintenanceBreakdownUpdateManyMutationInput; action: string; reason?: string; change: { before?: unknown; after?: unknown } }>) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.getBreakdown(actor, id, tx);
      if (!allowed.includes(row.status)) throw new ConflictException(`Breakdown is ${row.status}`);
      const { data, action, reason, change } = await fn(tx, row);
      const done = await tx.maintenanceBreakdown.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (done.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, action, "MaintenanceBreakdown", id, reason, tx, change);
      return this.getBreakdown(actor, id, tx);
    });
  }

  startRepair(actor: ActorContext, id: string, v?: string) {
    return this.breakdownMutate(actor, id, v, ["REPORTED"], async () => ({ data: { status: "IN_REPAIR", repairStartedAt: new Date(), repairStartedBy: actor.actorId }, action: "START_REPAIR", change: { before: { status: "REPORTED" }, after: { status: "IN_REPAIR" } } }));
  }

  repaired(actor: ActorContext, id: string, v: string | undefined, dto: RepairedDto) {
    return this.breakdownMutate(actor, id, v, ["IN_REPAIR"], async (tx) => {
      await this.assertRefs(tx, actor, dto.ncrId, dto.capaId);
      return { data: { status: "REPAIRED", repairedAt: new Date(), repairedBy: actor.actorId, cause: dto.cause, action: dto.action, ...(dto.ncrId ? { ncrId: dto.ncrId } : {}), ...(dto.capaId ? { capaId: dto.capaId } : {}) }, action: "REPAIRED", reason: dto.cause, change: { before: { status: "IN_REPAIR" }, after: { status: "REPAIRED", ncrId: dto.ncrId, capaId: dto.capaId } } };
    });
  }

  // 검증(수리자와 다른 사람): 정지시킨 설비를 RUNNING으로 되돌리고 다운타임(발생~검증, 분)을 확정한다.
  verifyBreakdown(actor: ActorContext, id: string, v: string | undefined, dto: VerifyBreakdownDto) {
    return this.breakdownMutate(actor, id, v, ["REPAIRED"], async (tx, row) => {
      if (row.repairedBy === actor.actorId) throw new ForbiddenException("The repairer cannot verify the repair");
      const now = new Date();
      const downtime = row.stopsAsset ? downtimeMinutes(row.occurredAt, now) : 0;
      if (row.stopsAsset) await this.resumeAsset(tx, actor, row.assetId, row.breakdownNo);
      await this.event(tx, actor, row.assetId, "BREAKDOWN_FIXED", { note: `${row.breakdownNo} downtime ${downtime}min` });
      return { data: { status: "VERIFIED", verifiedAt: now, verifiedBy: actor.actorId, verifyNote: dto.note, downtimeMinutes: downtime }, action: "VERIFY", reason: dto.note, change: { before: { status: "REPAIRED" }, after: { status: "VERIFIED", downtimeMinutes: downtime } } };
    });
  }

  cancelBreakdown(actor: ActorContext, id: string, v: string | undefined, dto: CancelOrderDto) {
    return this.breakdownMutate(actor, id, v, ["REPORTED", "IN_REPAIR"], async (tx, row) => {
      if (row.stopsAsset) await this.resumeAsset(tx, actor, row.assetId, `${row.breakdownNo} cancelled`);
      return { data: { status: "CANCELLED", cancelReason: dto.reason }, action: "CANCEL", reason: dto.reason, change: { before: { status: row.status }, after: { status: "CANCELLED" } } };
    });
  }

  // ---- 4단계: KPI. 폐기 전 설비도 기간과 겹치면 포함한다(설비 등록 시각 이후만 가동시간으로 센다).
  async kpi(actor: ActorContext, q: KpiQueryDto) {
    const { start, end } = kpiPeriod(q.from, q.to, new Date());
    const assets = await this.prisma.maintenanceAsset.findMany({ where: { companyCode: actor.companyCode, ...(q.assetId ? { id: q.assetId } : {}), createdAt: { lt: end } }, select: { id: true, assetNo: true, name: true, status: true, createdAt: true }, orderBy: { assetNo: "asc" }, take: 200 });
    if (q.assetId && !assets.length && !(await this.prisma.maintenanceAsset.findFirst({ where: { id: q.assetId, companyCode: actor.companyCode }, select: { id: true } }))) throw new NotFoundException("Asset not found");
    const groups = await this.prisma.maintenanceBreakdown.groupBy({ by: ["assetId", "stopsAsset"], where: { companyCode: actor.companyCode, status: "VERIFIED", occurredAt: { gte: start, lt: end }, assetId: { in: assets.map((a) => a.id) } }, _count: { _all: true }, _sum: { downtimeMinutes: true } });
    const rows = assets.map((a) => {
      const from = Math.max(start.getTime(), a.createdAt.getTime());
      const periodMinutes = Math.max(0, Math.round((end.getTime() - from) / 60_000));
      const stop = groups.find((g) => g.assetId === a.id && g.stopsAsset);
      const minor = groups.find((g) => g.assetId === a.id && !g.stopsAsset);
      return { assetId: a.id, assetNo: a.assetNo, name: a.name, status: a.status, ...computeKpi(periodMinutes, stop?._count._all ?? 0, stop?._sum.downtimeMinutes ?? 0), nonStopBreakdowns: minor?._count._all ?? 0 };
    });
    const total = computeKpi(rows.reduce((n, r) => n + r.periodMinutes, 0), rows.reduce((n, r) => n + r.failures, 0), rows.reduce((n, r) => n + r.downtimeMinutes, 0));
    return { from: start.toISOString(), to: end.toISOString(), total, assets: rows };
  }
}
