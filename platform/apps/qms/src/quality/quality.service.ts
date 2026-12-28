// Quality-to-Resolution Aggregate의 상태전이와 원자적 감사·Event 기록을 수행한다.
import { Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import { v7 as uuidv7 } from "uuid";
import { InspectionType, Prisma, QualityDecision, Severity } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService, problem } from "../common/platform";
import { DefectService } from "../defect/defect.service";
import { MetrologyService } from "../metrology/metrology.service";
import { PrismaService } from "../prisma/prisma";
import { assertSamplingConfig, type SamplingPlan } from "../sampling/sampling.policy";
import { SamplingService } from "../sampling/sampling.service";
import { assertSpcConfig } from "../spc/spc.policy";
import { SpcService } from "../spc/spc.service";
import type { AnalysisDto, CompleteActionDto, CompleteLotDto, ContainmentDto, CreateActionDto, CreateCapaDto, CreateLotDto, CreateNcrDto, CreateSpecificationDto, DispositionDto, EffectivenessDto, UpdateCapaDto, UpdateSpecificationDto } from "./quality.dto";
import { PlmProductClient } from "../plm/plm-product.client";
import { TrainingService } from "../training/training.service";
import { assertCapaReady, assertDifferentActor, assertLimits, assertTransition, countNonconforming, decideInspection, type Characteristic, type MeasurementValue } from "./quality.policy";
import { BLOCKING_STATUSES } from "../supplier/supplier.policy";

@Injectable()
export class QualityService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly defects: DefectService, private readonly spc: SpcService, private readonly sampling: SamplingService, private readonly metrology: MetrologyService, private readonly plm: PlmProductClient, private readonly training: TrainingService) {}
  private json(value: object) { return value as Prisma.InputJsonValue; }
  private mesRequestHash(dto: CreateLotDto) {
    const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
      : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)])) : value;
    return createHash("sha256").update(JSON.stringify(canonical(dto))).digest("hex");
  }
  private async spec(id: string, companyCode: string) { return this.prisma.inspectionSpecification.findFirst({ where: { id, companyCode } }).then((v) => v ?? Promise.reject(problem(404, "Inspection specification not found"))); }
  private async lot(id: string, companyCode: string) { return this.prisma.inspectionLot.findFirst({ where: { id, companyCode }, include: { measurements: true, specification: { select: { code: true } } } }).then((v) => v ?? Promise.reject(problem(404, "Inspection lot not found"))); }
  private async ncr(id: string, companyCode: string) { return this.prisma.nonconformance.findFirst({ where: { id, companyCode } }).then((v) => v ?? Promise.reject(problem(404, "Nonconformance not found"))); }
  private async capa(id: string, companyCode: string) { return this.prisma.capa.findFirst({ where: { id, companyCode }, include: { actions: true } }).then((v) => v ?? Promise.reject(problem(404, "CAPA not found"))); }
  private checkVersion(actual: number, raw?: string) { if (actual !== parseVersion(raw)) throw problem(409, "Version conflict"); }
  // 트랜잭션 첫 쓰기로 Lot 행을 잠그고 버전·상태를 다시 확인한다. 트랜잭션 밖 확인만으로는 동시 측정·완료가 둘 다 통과한다.
  private async lockInProgress(tx: Prisma.TransactionClient, id: string, version: number) {
    const locked = await tx.inspectionLot.updateMany({ where: { id, version, status: "IN_PROGRESS" }, data: { version: { increment: 1 } } });
    if (locked.count !== 1) throw problem(409, "Inspection lot changed concurrently; reload and retry");
  }
  private async assertSpecificationUsable(tx: Prisma.TransactionClient, id: string, companyCode: string, creating = false) {
    const rows = await tx.$queryRaw<{ status: string }[]>(Prisma.sql`
      SELECT status::text AS status FROM "qms"."inspection_specifications"
      WHERE id = ${id}::uuid AND company_code = ${companyCode} FOR SHARE
    `);
    if (rows.length !== 1 || rows[0].status === "OBSOLETE" || (creating && rows[0].status !== "ACTIVE")) {
      throw problem(409, "Inspection specification is withdrawn or no longer active; QMS review is required");
    }
  }

  listSpecifications(actor: ActorContext, status?: string, productId?: string) { return this.prisma.inspectionSpecification.findMany({ where: { companyCode: actor.companyCode, status: status as never, productId }, orderBy: { createdAt: "desc" } }); }
  getSpecification(actor: ActorContext, id: string) { return this.spec(id, actor.companyCode); }
  async createSpecification(actor: ActorContext, dto: CreateSpecificationDto) {
    dto.characteristics.forEach((item) => { assertLimits(item); assertSpcConfig(item); }); assertSamplingConfig(dto.sampling);
    await this.plm.assertProduct(actor.companyCode, dto.productId, dto.productRevisionId);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.inspectionSpecification.create({ data: { id: uuidv7(), companyCode: actor.companyCode, code: dto.code, revision: dto.revision, inspectionType: dto.inspectionType as InspectionType, productId: dto.productId, productRevisionId: dto.productRevisionId, operationId: dto.operationId, partnerId: dto.partnerId, effectiveFrom: new Date(dto.effectiveFrom), effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : undefined, samplingPlanCode: dto.samplingPlanCode, sampling: dto.sampling ? this.json(dto.sampling) : undefined, workInstructions: dto.workInstructions ? this.json([...new Set(dto.workInstructions)]) : undefined, characteristics: this.json(dto.characteristics), createdBy: actor.actorId } });
      await this.platform.audit(actor, "CREATE", "InspectionSpecification", row.id, undefined, tx); return row;
    });
  }
  async updateSpecification(actor: ActorContext, id: string, version: string | undefined, dto: UpdateSpecificationDto) {
    dto.characteristics?.forEach((item) => { assertLimits(item); assertSpcConfig(item); }); assertSamplingConfig(dto.sampling);
    const current = await this.spec(id, actor.companyCode); this.checkVersion(current.version, version); assertTransition(current.status, "DRAFT");
    return this.prisma.inspectionSpecification.update({ where: { id }, data: { ...dto, effectiveFrom: dto.effectiveFrom ? new Date(dto.effectiveFrom) : undefined, effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : undefined, characteristics: dto.characteristics ? this.json(dto.characteristics) : undefined, sampling: dto.sampling ? this.json(dto.sampling) : undefined, workInstructions: dto.workInstructions ? this.json([...new Set(dto.workInstructions)]) : undefined, version: { increment: 1 } } });
  }
  async submitSpecification(actor: ActorContext, id: string, version?: string) {
    const row = await this.spec(id, actor.companyCode); this.checkVersion(row.version, version); assertTransition(row.status, "DRAFT");
    return this.prisma.$transaction(async (tx) => { const updated = await tx.inspectionSpecification.update({ where: { id }, data: { status: "IN_REVIEW", version: { increment: 1 } } }); await this.platform.audit(actor, "SUBMIT", "InspectionSpecification", id, undefined, tx); return updated; });
  }
  async reviewSpecification(actor: ActorContext, id: string, version: string | undefined, approved: boolean) {
    const row = await this.spec(id, actor.companyCode); this.checkVersion(row.version, version); assertTransition(row.status, "IN_REVIEW"); assertDifferentActor(actor.actorId, row.createdBy, "review");
    return this.prisma.$transaction(async (tx) => { const updated = await tx.inspectionSpecification.update({ where: { id }, data: { status: approved ? "IN_REVIEW" : "DRAFT", reviewedBy: actor.actorId, version: { increment: 1 } } }); await this.platform.audit(actor, approved ? "REVIEW_APPROVE" : "REVIEW_REJECT", "InspectionSpecification", id, undefined, tx); return updated; });
  }
  async activateSpecification(actor: ActorContext, id: string, version?: string) {
    const row = await this.spec(id, actor.companyCode); this.checkVersion(row.version, version); assertTransition(row.status, "IN_REVIEW"); assertDifferentActor(actor.actorId, row.createdBy, "approval");
    return this.prisma.$transaction(async (tx) => { const active = await tx.inspectionSpecification.update({ where: { id }, data: { status: "ACTIVE", approvedBy: actor.actorId, version: { increment: 1 } } }); await this.platform.audit(actor, "ACTIVATE", "InspectionSpecification", id, undefined, tx); await this.platform.event("com.ax.qms.inspection-specification.activated.v1", { specificationId: id, companyCode: actor.companyCode }, tx); return active; });
  }
  async emergencyWithdrawSpecification(actor: ActorContext, id: string, version: string | undefined, reason: string) {
    if (!reason?.trim()) throw problem(422, "Emergency withdrawal reason is required");
    const expected = parseVersion(version);
    return this.prisma.$transaction(async (tx) => {
      const changed = await tx.inspectionSpecification.updateMany({ where: { id, companyCode: actor.companyCode, status: "ACTIVE", version: expected }, data: { status: "OBSOLETE", version: { increment: 1 } } });
      if (changed.count !== 1) throw problem(409, "Active inspection specification version changed; reload and retry");
      const row = await tx.inspectionSpecification.findUniqueOrThrow({ where: { id } });
      await this.platform.audit(actor, "EMERGENCY_WITHDRAW", "InspectionSpecification", id, reason, tx);
      await this.platform.event("com.ax.qms.inspection-specification.withdrawn.v1", { specificationId: id, companyCode: actor.companyCode, reason }, tx);
      return row;
    });
  }

  listLots(actor: ActorContext, status?: string, productId?: string, workCenter?: string) { return this.prisma.inspectionLot.findMany({ where: { companyCode: actor.companyCode, status: status as never, productId, workCenter }, include: { measurements: true, specification: { select: { code: true } } }, orderBy: { createdAt: "desc" } }); }
  getLot(actor: ActorContext, id: string) { return this.lot(id, actor.companyCode); }
  async createLot(actor: ActorContext, dto: CreateLotDto) {
    const mes = dto.mesCorrelation;
    if (dto.sourceReference.sourceSystem === "MES" && dto.sourceReference.referenceType === "PRODUCTION_RESULT" && !mes) throw problem(422, "MES production result requires explicit correlation");
    if (mes && (dto.sourceReference.sourceSystem !== "MES" || dto.sourceReference.referenceType !== "PRODUCTION_RESULT" || dto.sourceReference.referenceId !== mes.productionResultId || !dto.lotNo)) throw problem(422, "MES production result, work order and LOT correlation must agree");
    if (mes && !dto.specificationId) throw problem(422, "MES inspection requires an explicit approved specification ID");
    const requestHash = mes ? this.mesRequestHash(dto) : undefined;
    const replay = async () => {
      if (!mes) return undefined;
      const existing = await this.prisma.inspectionLot.findFirst({ where: { companyCode: actor.companyCode, mesProductionResultId: mes.productionResultId } });
      if (!existing) return undefined;
      if (existing.mesRequestHash !== requestHash) throw problem(409, "MES production result was already registered with different inspection data");
      return existing;
    };
    const previous = await replay(); if (previous) return previous;
    // 협력사 코드는 수입검사에만 의미가 있다(평가표가 INCOMING만 집계).
    if (dto.supplierCode && dto.inspectionType !== "INCOMING") throw problem(422, "supplierCode applies only to an INCOMING inspection lot");
    if (dto.supplierCode) {
      const supplier = await this.prisma.supplier.findFirst({ where: { companyCode: actor.companyCode, code: dto.supplierCode }, select: { status: true } });
      if (supplier && BLOCKING_STATUSES.includes(supplier.status) && dto.supplierStatusAcknowledged !== true) throw problem(422, `Supplier is ${supplier.status}; set supplierStatusAcknowledged to create the lot`);
    }
    await this.plm.assertProduct(actor.companyCode, dto.productId, dto.productRevisionId);
    const specification = await this.prisma.inspectionSpecification.findFirst({ where: { companyCode: actor.companyCode, status: "ACTIVE", inspectionType: dto.inspectionType as InspectionType, ...(dto.specificationId ? { id: dto.specificationId } : {}), OR: [{ productId: dto.productId }, { productId: null }] }, orderBy: { effectiveFrom: "desc" } });
    if (!specification) throw problem(422, "Active inspection specification not found");
    if (mes) {
      const today = new Date().toISOString().slice(0, 10);
      if (specification.productId !== dto.productId || (specification.productRevisionId && specification.productRevisionId !== dto.productRevisionId)
        || specification.effectiveFrom.toISOString().slice(0, 10) > today
        || (specification.effectiveTo && specification.effectiveTo.toISOString().slice(0, 10) < today)) throw problem(422, "MES inspection specification product, revision or effective period does not match");
    }
    const sampling = await this.sampling.planFor(actor.companyCode, specification, dto.quantity);
    try {
      return await this.prisma.$transaction(async tx => { await this.assertSpecificationUsable(tx, specification.id, actor.companyCode, true); return tx.inspectionLot.create({ data: { sampling: sampling ? this.json(sampling) : undefined, id: uuidv7(), companyCode: actor.companyCode, specificationId: specification.id, specificationRevision: specification.revision, specificationSnapshot: this.json({ characteristics: specification.characteristics, ...(specification.workInstructions ? { workInstructions: specification.workInstructions } : {}) }), inspectionType: dto.inspectionType as InspectionType, productId: dto.productId, productRevisionId: dto.productRevisionId, lotNo: dto.lotNo, serialNo: dto.serialNo, quantity: dto.quantity, workCenter: dto.workCenter, supplierCode: dto.supplierCode, sourceReference: this.json(dto.sourceReference), additionalReferences: dto.additionalReferences ? this.json(dto.additionalReferences) : undefined, mesProductionResultId: mes?.productionResultId, mesWorkOrderId: mes?.workOrderId, mesLotId: mes?.lotId, mesRequestHash: requestHash } }); });
    } catch (error) {
      if (mes && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") { const winner = await replay(); if (winner) return winner; }
      throw error;
    }
  }
  async startLot(actor: ActorContext, id: string, version?: string) {
    const row = await this.lot(id, actor.companyCode); this.checkVersion(row.version, version); assertTransition(row.status, "READY");
    return this.prisma.$transaction(async (tx) => { await this.assertSpecificationUsable(tx, row.specificationId, actor.companyCode); const updated = await tx.inspectionLot.update({ where: { id }, data: { status: "IN_PROGRESS", version: { increment: 1 } } }); await this.platform.audit(actor, "START", "InspectionLot", id, undefined, tx); return updated; });
  }
  async measure(actor: ActorContext, id: string, version: string | undefined, dto: { characteristicCode: string; numericValue?: string; textValue?: string; booleanValue?: boolean; measuredAt: string; correctsMeasurementId?: string; correctionReason?: string; equipmentId?: string }) {
    await this.training.assertInspectionAllowed(actor); // P13: 검사 차단 교육 미이수 검사원은 403(과정 없으면 no-op)
    const row = await this.lot(id, actor.companyCode); this.checkVersion(row.version, version); assertTransition(row.status, "IN_PROGRESS");
    const values = [dto.numericValue, dto.textValue, dto.booleanValue].filter((v) => v !== undefined); if (values.length !== 1) throw problem(422, "Exactly one measurement value is required");
    if (Boolean(dto.correctsMeasurementId) !== Boolean(dto.correctionReason)) throw problem(422, "Correction measurement and reason must be provided together");
    // 측정 시각은 Lot 생성 하루 전 ~ 현재+5분. 과거·미래 시각으로 SPC 판정 창을 벗어나는 것을 막는다.
    const measuredAt = new Date(dto.measuredAt);
    if (measuredAt.getTime() > Date.now() + 5 * 60_000 || measuredAt.getTime() < row.createdAt.getTime() - 86_400_000) throw problem(422, "measuredAt must be between one day before lot creation and now");
    let equipmentId = dto.equipmentId;
    if (dto.correctsMeasurementId) {
      const target = row.measurements.find((m) => m.id === dto.correctsMeasurementId);
      if (!target || target.characteristicCode !== dto.characteristicCode) throw problem(422, "Corrected measurement must belong to this lot and characteristic");
      if (row.measurements.some((m) => m.correctsMeasurementId === target.id)) throw problem(409, "Measurement is already corrected");
      // 정정은 계측기를 생략하면 원측정의 계측기를 이어받는다(비우면 추적성·불합격 영향 범위에서 빠진다).
      equipmentId ??= target.equipmentId ?? undefined;
    }
    // 원측정 설비를 이어받은 정정은 다시 쓴 것이 아니라 입력 오류 수정이므로 사용 횟수를 늘리지 않는다.
    const inheritedEquipment = Boolean(dto.correctsMeasurementId) && !dto.equipmentId;
    const characteristic = (row.specificationSnapshot as { characteristics?: Characteristic[] }).characteristics?.find((c) => c.code === dto.characteristicCode);
    if (characteristic?.gaugeRequired && !equipmentId) throw problem(422, `Characteristic ${dto.characteristicCode} requires a calibrated gauge (equipmentId)`);
    return this.prisma.$transaction(async (tx) => { await this.assertSpecificationUsable(tx, row.specificationId, actor.companyCode); await this.lockInProgress(tx, id, row.version); if (equipmentId) { await this.metrology.assertUsable(tx, actor.companyCode, equipmentId, measuredAt, Boolean(characteristic?.gaugeRequired)); if (!inheritedEquipment) await this.metrology.recordUsage(tx, actor.companyCode, equipmentId); } const measurement = await tx.measurement.create({ data: { id: uuidv7(), equipmentId, inspectionLotId: id, characteristicCode: dto.characteristicCode, numericValue: dto.numericValue, textValue: dto.textValue, booleanValue: dto.booleanValue, measuredAt, measuredBy: actor.actorId, correctsMeasurementId: dto.correctsMeasurementId, correctionReason: dto.correctionReason } }); await this.platform.audit(actor, "MEASURE", "InspectionLot", id, dto.correctionReason, tx); const spcSignal = await this.spc.evaluate(tx, actor, row, measurement); return { ...measurement, spcSignal }; });
  }
  async completeLot(actor: ActorContext, id: string, version: string | undefined, dto: CompleteLotDto) {
    const row = await this.lot(id, actor.companyCode); this.checkVersion(row.version, version); assertTransition(row.status, "IN_PROGRESS"); await this.spc.assertNoGate(actor.companyCode, id);
    const snapshot = row.specificationSnapshot as { characteristics?: Characteristic[] }; let decision: "PASS" | "FAIL" | "CONDITIONAL_ACCEPT" = decideInspection(snapshot.characteristics ?? [], row.measurements.map((m) => ({ characteristicCode: m.characteristicCode, numericValue: m.numericValue?.toString(), textValue: m.textValue ?? undefined, booleanValue: m.booleanValue ?? undefined, correctsMeasurementId: m.correctsMeasurementId ?? undefined } satisfies MeasurementValue)));
    // 샘플링 Lot은 부적합 수 ≤ Ac면 합격이다. 기록된 규격 이탈 측정보다 적게 신고할 수 없다.
    const plan = row.sampling as SamplingPlan | null;
    let samplingResult: { inspected: number; nonconforming: number; accepted: boolean } | undefined;
    if (plan) {
      if (dto.sampleInspected === undefined || dto.nonconformingCount === undefined) throw problem(422, "sampleInspected and nonconformingCount are required for a sampled lot");
      if (dto.sampleInspected < plan.sampleSize) throw problem(422, `At least ${plan.sampleSize} units must be inspected (inspected ${dto.sampleInspected})`);
      if (dto.nonconformingCount > dto.sampleInspected) throw problem(422, "nonconformingCount cannot exceed sampleInspected");
      const recorded = countNonconforming(snapshot.characteristics ?? [], row.measurements.map((m) => ({ id: m.id, characteristicCode: m.characteristicCode, numericValue: m.numericValue?.toString(), textValue: m.textValue ?? undefined, booleanValue: m.booleanValue ?? undefined, correctsMeasurementId: m.correctsMeasurementId ?? undefined })));
      if (dto.nonconformingCount < recorded) throw problem(422, `nonconformingCount ${dto.nonconformingCount} is below the ${recorded} nonconforming measurement(s) recorded`);
      samplingResult = { inspected: dto.sampleInspected, nonconforming: dto.nonconformingCount, accepted: dto.nonconformingCount <= plan.ac };
      decision = samplingResult.accepted ? "PASS" : "FAIL";
    }
    if (decision === "FAIL" && dto.conditionalAcceptanceReason && dto.approvedExceptionReference) decision = "CONDITIONAL_ACCEPT";
    return this.prisma.$transaction(async (tx) => {
      await this.assertSpecificationUsable(tx, row.specificationId, actor.companyCode); await this.lockInProgress(tx, id, row.version); await this.spc.assertNoGate(actor.companyCode, id, tx);
      // 전환 규칙은 특채 전 원 검사 결과로 판단한다.
      const switching = plan && samplingResult ? await this.sampling.recordOutcome(tx, actor, row.specification.code, plan, samplingResult.nonconforming) : undefined;
      let nonconformanceId: string | undefined;
      if (decision === "FAIL") { nonconformanceId = uuidv7(); await tx.nonconformance.create({ data: { id: nonconformanceId, companyCode: actor.companyCode, sourceType: "INSPECTION", severity: "MAJOR", description: `Inspection lot ${id} failed`, inspectionLotId: id, affectedReference: row.sourceReference as Prisma.InputJsonValue, raisedBy: actor.actorId } }); await this.platform.event("com.ax.qms.nonconformance.raised.v1", { nonconformanceId, inspectionLotId: id, companyCode: actor.companyCode }, tx); }
      const completed = await tx.inspectionLot.update({ where: { id }, data: { status: "COMPLETED", decision: decision as QualityDecision, conditionalAcceptanceReason: dto.conditionalAcceptanceReason, approvedExceptionReference: dto.approvedExceptionReference ? this.json(dto.approvedExceptionReference) : undefined, nonconformanceId, sampling: plan && samplingResult ? this.json({ ...plan, result: { ...samplingResult, switchingApplied: switching?.applied ?? false, severityAfter: switching?.state.severity } }) : undefined } });
      await this.platform.audit(actor, "COMPLETE", "InspectionLot", id, undefined, tx); await this.platform.event("com.ax.qms.inspection.completed.v1", { inspectionLotId: id, decision, nonconformanceId, companyCode: actor.companyCode,
        // Additive source-owned evidence. Legacy consumers may ignore these fields; MES must reject their absence.
        mesProductionResultId: completed.mesProductionResultId, mesWorkOrderId: completed.mesWorkOrderId, mesLotId: completed.mesLotId,
        specificationId: completed.specificationId, specificationRevision: completed.specificationRevision }, tx); return completed;
    });
  }

  listNcrs(actor: ActorContext, status?: string) { return this.prisma.nonconformance.findMany({ where: { companyCode: actor.companyCode, status: status as never }, orderBy: { createdAt: "desc" } }); }
  getNcr(actor: ActorContext, id: string) { return this.ncr(id, actor.companyCode); }
  async createNcr(actor: ActorContext, dto: CreateNcrDto) {
    await this.defects.assertCodes(actor.companyCode, dto);
    await this.defects.assertLot(actor.companyCode, dto.inspectionLotId);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.nonconformance.create({ data: { id: uuidv7(), companyCode: actor.companyCode, sourceType: dto.sourceType, severity: dto.severity as Severity, description: dto.description, inspectionLotId: dto.inspectionLotId, affectedReference: this.json(dto.affectedReference), additionalReferences: dto.additionalReferences ? this.json(dto.additionalReferences) : undefined, defectCodes: dto.defectCodes ?? [], defectLocation: dto.defectLocation, quantity: dto.quantity, raisedBy: actor.actorId } });
      await this.platform.audit(actor, "CREATE", "Nonconformance", row.id, undefined, tx); await this.platform.event("com.ax.qms.nonconformance.raised.v1", { nonconformanceId: row.id, inspectionLotId: row.inspectionLotId ?? undefined, companyCode: actor.companyCode }, tx); return row;
    });
  }
  async contain(actor: ActorContext, id: string, version: string | undefined, dto: ContainmentDto) {
    const row = await this.ncr(id, actor.companyCode); this.checkVersion(row.version, version); assertTransition(row.status, "OPEN");
    return this.prisma.$transaction(async (tx) => { const updated = await tx.nonconformance.update({ where: { id }, data: { containment: this.json(dto), status: "CONTAINED", executionStatus: "PENDING", requestId: uuidv7(), version: { increment: 1 } } }); await this.platform.audit(actor, "CONTAIN", "Nonconformance", id, undefined, tx); return updated; });
  }
  async analyze(actor: ActorContext, id: string, version: string | undefined, dto: AnalysisDto) {
    const row = await this.ncr(id, actor.companyCode); this.checkVersion(row.version, version); if (!["OPEN", "CONTAINED"].includes(row.status)) throw problem(409, "Invalid NCR state");
    return this.prisma.$transaction(async (tx) => { const updated = await tx.nonconformance.update({ where: { id }, data: { analysis: this.json(dto), status: "UNDER_ANALYSIS", version: { increment: 1 } } }); await this.platform.audit(actor, "ANALYZE", "Nonconformance", id, undefined, tx); return updated; });
  }
  async dispose(actor: ActorContext, id: string, version: string | undefined, dto: DispositionDto) { const row = await this.ncr(id, actor.companyCode); this.checkVersion(row.version, version); assertTransition(row.status, "UNDER_ANALYSIS"); assertDifferentActor(actor.actorId, row.raisedBy, "disposition approval"); if (dto.disposition === "USE_AS_IS" && !dto.concessionReference) throw problem(422, "Concession evidence is required"); return this.prisma.$transaction(async (tx) => { const requestId = uuidv7(); const updated = await tx.nonconformance.update({ where: { id }, data: { disposition: this.json(dto), status: "DISPOSITIONED", executionStatus: dto.disposition === "USE_AS_IS" ? "NOT_REQUIRED" : "PENDING", requestId, approvedBy: actor.actorId, version: { increment: 1 } } }); await this.platform.audit(actor, "DISPOSITION", "Nonconformance", id, dto.reason, tx); await this.platform.event("com.ax.qms.disposition.decided.v1", { nonconformanceId: id, requestId, ...dto, companyCode: actor.companyCode }, tx); const ref = (row.affectedReference ?? {}) as Record<string, unknown>; if (row.sourceType === "CUSTOMER_CLAIM" && typeof ref.qmsCorrelationId === "string") { await this.platform.event("com.ax.qms.customer-claim.status-changed.v1", { qmsCorrelationId: ref.qmsCorrelationId, qmsCaseId: id, claimId: ref.claimId ?? undefined, status: "RESPONSE_READY", companyCode: actor.companyCode }, tx); } return updated; }); }
  async closeNcr(actor: ActorContext, id: string, version: string | undefined, reason: string) {
    const row = await this.ncr(id, actor.companyCode); this.checkVersion(row.version, version); assertTransition(row.status, "DISPOSITIONED"); if (row.executionStatus === "PENDING" || row.executionStatus === "FAILED") throw problem(409, "Execution is incomplete");
    return this.prisma.$transaction(async (tx) => { const updated = await tx.nonconformance.update({ where: { id }, data: { status: "CLOSED", version: { increment: 1 } } }); await this.platform.audit(actor, "CLOSE", "Nonconformance", id, reason, tx); const ref = (row.affectedReference ?? {}) as Record<string, unknown>; if (row.sourceType === "CUSTOMER_CLAIM" && typeof ref.qmsCorrelationId === "string") { await this.platform.event("com.ax.qms.customer-claim.status-changed.v1", { qmsCorrelationId: ref.qmsCorrelationId, qmsCaseId: id, claimId: ref.claimId ?? undefined, status: "RESPONSE_READY", companyCode: actor.companyCode }, tx); } return updated; });
  }

  listCapas(actor: ActorContext, status?: string) { return this.prisma.capa.findMany({ where: { companyCode: actor.companyCode, status: status as never }, include: { actions: true }, orderBy: { createdAt: "desc" } }); }
  getCapa(actor: ActorContext, id: string) { return this.capa(id, actor.companyCode); }
  createCapa(actor: ActorContext, dto: CreateCapaDto) {
    return this.prisma.$transaction(async (tx) => { const row = await tx.capa.create({ data: { id: uuidv7(), companyCode: actor.companyCode, title: dto.title, sourceReference: this.json(dto.sourceReference), dueDate: new Date(dto.dueDate), createdBy: actor.actorId } }); await this.platform.audit(actor, "CREATE", "Capa", row.id, undefined, tx); return row; });
  }
  async updateCapa(actor: ActorContext, id: string, version: string | undefined, dto: UpdateCapaDto) { const row = await this.capa(id, actor.companyCode); this.checkVersion(row.version, version); assertTransition(row.status, "DRAFT"); return this.prisma.capa.update({ where: { id }, data: { ...dto, dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined, version: { increment: 1 } }, include: { actions: true } }); }
  async addAction(actor: ActorContext, id: string, version: string | undefined, dto: CreateActionDto) { const row = await this.capa(id, actor.companyCode); this.checkVersion(row.version, version); assertTransition(row.status, "DRAFT"); return this.prisma.$transaction(async (tx) => { const action = await tx.capaAction.create({ data: { id: uuidv7(), capaId: id, actionType: dto.actionType, description: dto.description, ownerId: dto.ownerId, dueDate: new Date(dto.dueDate) } }); await tx.capa.update({ where: { id }, data: { version: { increment: 1 } } }); return action; }); }
  async transitionCapa(actor: ActorContext, id: string, version: string | undefined, from: string, to: "IN_REVIEW" | "APPROVED" | "IN_PROGRESS" | "EFFECTIVENESS_REVIEW") {
    const row = await this.capa(id, actor.companyCode); this.checkVersion(row.version, version); assertTransition(row.status, from); if (to === "IN_REVIEW") assertCapaReady(row, row.actions.length); if (to === "APPROVED") assertDifferentActor(actor.actorId, row.createdBy, "CAPA approval");
    return this.prisma.$transaction(async (tx) => { const updated = await tx.capa.update({ where: { id }, data: { status: to, approvedBy: to === "APPROVED" ? actor.actorId : undefined, version: { increment: 1 } }, include: { actions: true } }); await this.platform.audit(actor, `TRANSITION_${to}`, "Capa", id, undefined, tx); return updated; });
  }
  async completeAction(actor: ActorContext, capaId: string, actionId: string, dto: CompleteActionDto) {
    // O1 하드닝: capa(companyCode 검증 완료)에 속한 actionId인지 검증하고 updateMany에 capaId 조건을 강제한다.
    const capa = await this.capa(capaId, actor.companyCode);
    assertTransition(capa.status, "IN_PROGRESS");
    if (!capa.actions.some((a) => a.id === actionId)) throw problem(404, "CAPA action not found");
    return this.prisma.$transaction(async (tx) => {
      const updatedCount = await tx.capaAction.updateMany({ where: { id: actionId, capaId }, data: { status: "COMPLETED", completedAt: new Date(dto.completedAt), completedBy: actor.actorId, evidenceUri: dto.evidenceUri } });
      if (updatedCount.count !== 1) throw problem(404, "CAPA action not found");
      const action = await tx.capaAction.findFirstOrThrow({ where: { id: actionId, capaId } });
      await this.platform.audit(actor, "COMPLETE_ACTION", "Capa", capaId, actionId, tx);
      const open = await tx.capaAction.count({ where: { capaId, status: { not: "COMPLETED" } } });
      if (open === 0) await tx.capa.update({ where: { id: capaId }, data: { status: "EFFECTIVENESS_REVIEW", version: { increment: 1 } } });
      return action;
    });
  }
  async effectiveness(actor: ActorContext, id: string, version: string | undefined, dto: EffectivenessDto) {
    const row = await this.capa(id, actor.companyCode); this.checkVersion(row.version, version); assertTransition(row.status, "EFFECTIVENESS_REVIEW"); if (row.actions.some((a) => a.completedBy === actor.actorId)) throw problem(403, "Action completer cannot review effectiveness");
    return this.prisma.$transaction(async (tx) => { const updated = await tx.capa.update({ where: { id }, data: { effectivenessResult: dto.result as never, effectivenessReview: this.json(dto), effectivenessReviewedBy: actor.actorId, version: { increment: 1 } }, include: { actions: true } }); await this.platform.audit(actor, "EFFECTIVENESS_REVIEW", "Capa", id, dto.result, tx); return updated; });
  }
  async closeCapa(actor: ActorContext, id: string, version?: string) {
    const row = await this.capa(id, actor.companyCode); this.checkVersion(row.version, version); assertTransition(row.status, "EFFECTIVENESS_REVIEW"); if (row.effectivenessResult !== "EFFECTIVE") throw problem(409, "Only effective CAPA can close");
    return this.prisma.$transaction(async (tx) => { const closed = await tx.capa.update({ where: { id }, data: { status: "CLOSED", version: { increment: 1 } }, include: { actions: true } }); await this.platform.audit(actor, "CLOSE", "Capa", id, undefined, tx); const ref = (row.sourceReference ?? {}) as Record<string, unknown>; await this.platform.event("com.ax.qms.capa.completed.v1", { capaId: id, claimId: typeof ref.claimId === "string" ? ref.claimId : undefined, companyCode: actor.companyCode }, tx); return closed; });
  }
  async traceability(actor: ActorContext, id: string) { const [lot, ncr, capa] = await Promise.all([this.prisma.inspectionLot.findFirst({ where: { id, companyCode: actor.companyCode } }), this.prisma.nonconformance.findFirst({ where: { id, companyCode: actor.companyCode } }), this.prisma.capa.findFirst({ where: { id, companyCode: actor.companyCode } })]); if (!lot && !ncr && !capa) throw problem(404, "Quality case not found"); const entity = lot ?? ncr ?? capa!; return { caseId: id, companyCode: actor.companyCode, references: ["sourceReference" in entity ? entity.sourceReference : "affectedReference" in entity ? entity.affectedReference : {}], timeline: [{ occurredAt: entity.createdAt.toISOString(), eventType: entity.constructor.name, entityId: id, summary: "Quality case created" }] }; }
}
