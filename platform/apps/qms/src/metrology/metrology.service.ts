// 계측기 마스터·교정 기록(정정 계보)·측정 시 계측기 사용 판정·불합격 교정 영향 측정·MSA 연구를 감사로그와 함께 처리한다(P4, DEC-QMS-WEB-019).
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { CalibrationDto, CreateEquipmentDto, CreateMsaStudyDto, EquipmentQueryDto, MaintenanceDto, UpdateEquipmentDto } from "./metrology.dto";
import { calibrationDueAt, correctionKeepsOrder, effectiveCalibration, type FailureWindow, failureWindows, gageRnR, maintenanceDueAt, type1Study, unusableReason } from "./metrology.policy";

const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const IMPACT_LIMIT = 200;
const FAILURE_IMPACT_LIMIT = 20;

@Injectable()
export class MetrologyService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  listEquipment(actor: ActorContext, query: EquipmentQueryDto) {
    const dueBefore = query.dueWithinDays !== undefined ? new Date(Date.now() + query.dueWithinDays * 86_400_000) : undefined;
    // 교정 도래 필터는 교정 대상(GAUGE)만. 다른 구분은 교정 만료일이 없어 전부 걸린다.
    if (dueBefore && query.category && query.category !== "GAUGE") return Promise.resolve([]);
    return this.prisma.equipment.findMany({
      where: { companyCode: actor.companyCode, status: query.status, equipmentCategory: query.category, ...(dueBefore ? { OR: [{ calibrationDueAt: { lte: dueBefore } }, { calibrationDueAt: null }], status: query.status ?? "ACTIVE", equipmentCategory: "GAUGE" } : {}) },
      orderBy: [{ calibrationDueAt: { sort: "asc", nulls: "first" } }, { code: "asc" }], take: 1000,
    });
  }

  async getEquipment(actor: ActorContext, id: string) {
    const equipment = await this.prisma.equipment.findFirst({ where: { id, companyCode: actor.companyCode }, include: { calibrations: { orderBy: [{ calibratedAt: "desc" }, { createdAt: "desc" }], take: 200 }, maintenances: { orderBy: [{ maintainedAt: "desc" }, { createdAt: "desc" }], take: 200 } } });
    if (!equipment) throw new NotFoundException("Equipment not found");
    // 영향 범위는 표시용 200건이 아니라 전체 교정 이력으로 계산한다. 재교정 합격 뒤에도 지난 불합격의 영향 범위는 남는다.
    const records = await this.prisma.calibrationRecord.findMany({ where: { equipmentId: id, companyCode: actor.companyCode } });
    const effective = effectiveCalibration(records);
    const failureImpacts = await Promise.all(failureWindows(records).slice(0, FAILURE_IMPACT_LIMIT).map((w) => this.impact(equipment.id, w)));
    return { ...equipment, impact: effective?.result === "FAIL" ? failureImpacts.find((f) => f.recordId === effective.id) ?? null : null, failureImpacts };
  }

  async createEquipment(actor: ActorContext, dto: CreateEquipmentDto) {
    const category = dto.equipmentCategory ?? "GAUGE";
    if (category === "GAUGE" && dto.calibrationIntervalDays === undefined) throw new UnprocessableEntityException("calibrationIntervalDays is required for a gauge");
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.equipment.create({ data: { id: uuidv7(), companyCode: actor.companyCode, code: dto.code, name: dto.name, equipmentCategory: category, equipmentType: dto.equipmentType, location: dto.location, resolution: dto.resolution, calibrationIntervalDays: dto.calibrationIntervalDays ?? 0, maintenanceIntervalDays: dto.maintenanceIntervalDays, usageLimit: dto.usageLimit, createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`Equipment code ${dto.code} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", "Equipment", row.id, dto.code, tx, { after: row });
      return row;
    });
  }

  async updateEquipment(actor: ActorContext, id: string, rawVersion: string | undefined, dto: UpdateEquipmentDto) {
    const expected = parseVersion(rawVersion);
    const { reason, ...data } = dto;
    if (Object.values(data).every((v) => v === undefined)) throw new BadRequestException("Nothing to update");
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.equipment.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!current) throw new NotFoundException("Equipment not found");
      if (current.status === "RETIRED") throw new UnprocessableEntityException("Retired equipment cannot be changed");
      const statusChange = data.status !== undefined && data.status !== current.status;
      if (statusChange && !reason?.trim()) throw new UnprocessableEntityException("reason is required to change equipment status");
      if (data.calibrationIntervalDays !== undefined && current.equipmentCategory !== "GAUGE") throw new UnprocessableEntityException("Only a gauge has a calibration interval");
      if (data.usageLimit !== undefined && data.usageLimit < current.usageCount) throw new UnprocessableEntityException(`usageLimit cannot be below the current usage count (${current.usageCount})`);
      const result = await tx.equipment.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      const updated = await tx.equipment.findFirstOrThrow({ where: { id, companyCode: actor.companyCode } });
      await this.platform.audit(actor, statusChange ? `STATUS_${data.status}` : "UPDATE", "Equipment", id, reason?.trim() || undefined, tx, { before: current, after: updated });
      return updated;
    });
  }

  // 교정 기록은 추가만 한다. 정정은 원기록을 가리키는 새 기록이며, 등록 후 유효 교정으로 계측기 캐시를 다시 계산한다.
  async recordCalibration(actor: ActorContext, id: string, dto: CalibrationDto) {
    const calibratedAt = new Date(dto.calibratedAt);
    if (calibratedAt.getTime() > Date.now() + 5 * 60_000) throw new UnprocessableEntityException("calibratedAt cannot be in the future");
    if (Boolean(dto.correctsRecordId) !== Boolean(dto.correctionReason?.trim())) throw new UnprocessableEntityException("Correction record and reason must be provided together");
    return this.prisma.$transaction(async (tx) => {
      // 계측기 행을 잠가 동시 교정 등록과 측정 판정(FOR SHARE)을 직렬화한다.
      const [equipment] = await tx.$queryRaw<{ id: string; status: string; category: string; calibration_interval_days: number }[]>`SELECT id, status, equipment_category AS category, calibration_interval_days FROM qms.equipment WHERE id = ${id}::uuid AND company_code = ${actor.companyCode} FOR UPDATE`;
      if (!equipment) throw new NotFoundException("Equipment not found");
      if (equipment.status === "RETIRED") throw new UnprocessableEntityException("Retired equipment cannot be calibrated");
      if (equipment.category !== "GAUGE") throw new UnprocessableEntityException("Only a gauge is calibrated; use maintenance records for other equipment");
      const before = await tx.calibrationRecord.findMany({ where: { equipmentId: id, companyCode: actor.companyCode } });
      const previous = effectiveCalibration(before);
      if (dto.correctsRecordId) {
        const target = before.find((r) => r.id === dto.correctsRecordId);
        if (!target) throw new UnprocessableEntityException("Corrected calibration record must belong to this equipment");
        if (before.some((r) => r.correctsRecordId === target.id)) throw new ConflictException("Calibration record is already corrected");
        // 불합격을 합격으로 바꾸는 정정은 불합격을 기록한 사람이 아닌 다른 엔지니어가 한다(4-eyes).
        if (target.result === "FAIL" && dto.result !== "FAIL" && target.performedBy === actor.actorId) throw new ForbiddenException("A different engineer must correct a failed calibration to a pass");
        if (!correctionKeepsOrder(before, target.id, calibratedAt, new Date())) throw new UnprocessableEntityException("A correction cannot move the record past another calibration record");
      } else if (previous && calibratedAt.getTime() < previous.calibratedAt.getTime()) {
        // 현재 유효 교정보다 이른 날짜의 새 기록은 유효 교정이 되지 못해 불합격을 숨길 수 있다. 과거 기록 수정은 정정으로만 한다.
        throw new UnprocessableEntityException("calibratedAt precedes the current effective calibration; record a correction instead");
      }
      const dueAt = calibrationDueAt(dto.result, calibratedAt, equipment.calibration_interval_days, dto.dueAt ? new Date(dto.dueAt) : undefined);
      const record = await tx.calibrationRecord.create({ data: { id: uuidv7(), companyCode: actor.companyCode, equipmentId: id, calibratedAt, result: dto.result, dueAt, certificateReference: dto.certificateReference ? (dto.certificateReference as unknown as Prisma.InputJsonValue) : undefined, note: dto.note, performedBy: actor.actorId, correctsRecordId: dto.correctsRecordId, correctionReason: dto.correctionReason } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException("Calibration record is already corrected") : error; });
      const records = [...before, record];
      const effective = effectiveCalibration(records);
      await tx.equipment.update({ where: { id }, data: { calibrationResult: effective?.result ?? null, calibrationDueAt: effective?.dueAt ?? null, version: { increment: 1 } } });
      await this.platform.audit(actor, dto.correctsRecordId ? "CALIBRATION_CORRECT" : "CALIBRATE", "Equipment", id, dto.correctionReason?.trim() || undefined, tx,
        { before: { effectiveRecordId: previous?.id ?? null, result: previous?.result ?? null, dueAt: previous?.dueAt ?? null }, after: { record, effectiveRecordId: effective?.id ?? null } });
      const window = effective?.result === "FAIL" ? failureWindows(records).find((w) => w.recordId === effective.id) : undefined;
      return { ...record, impact: window ? await this.impact(id, window, tx) : null };
    });
  }

  // 불합격 교정의 영향 범위(ISO 9001 7.1.5.2): 구간 안에서 이 계측기로 기록한 측정. 측정 시각은 소급 입력될 수 있으므로 측정 시각 또는 기록 시각이 구간 안이면 포함한다.
  private async impact(equipmentId: string, window: FailureWindow, tx: Prisma.TransactionClient | PrismaService = this.prisma) {
    const range = { ...(window.since ? { gte: window.since } : {}), ...(window.until ? { lt: window.until } : {}) };
    const where: Prisma.MeasurementWhereInput = { equipmentId, ...(window.since || window.until ? { OR: [{ measuredAt: range }, { createdAt: range }] } : {}) };
    const [measurementCount, lots] = await Promise.all([
      tx.measurement.count({ where }),
      tx.measurement.findMany({ where, distinct: ["inspectionLotId"], select: { inspectionLotId: true }, take: IMPACT_LIMIT + 1 }),
    ]);
    return { recordId: window.recordId, failedAt: window.failedAt, since: window.since, until: window.until, measurementCount, inspectionLotIds: lots.slice(0, IMPACT_LIMIT).map((l) => l.inspectionLotId), truncated: lots.length > IMPACT_LIMIT };
  }

  // 예방보전 기록도 교정과 같은 규칙: 추가만 하고 정정은 원기록을 가리키는 새 기록으로 한다. 유효 보전으로 캐시를 다시 계산한다.
  async recordMaintenance(actor: ActorContext, id: string, dto: MaintenanceDto) {
    const maintainedAt = new Date(dto.maintainedAt);
    if (maintainedAt.getTime() > Date.now() + 5 * 60_000) throw new UnprocessableEntityException("maintainedAt cannot be in the future");
    if (Boolean(dto.correctsRecordId) !== Boolean(dto.correctionReason?.trim())) throw new UnprocessableEntityException("Correction record and reason must be provided together");
    return this.prisma.$transaction(async (tx) => {
      const [equipment] = await tx.$queryRaw<{ id: string; status: string; maintenance_interval_days: number | null }[]>`SELECT id, status, maintenance_interval_days FROM qms.equipment WHERE id = ${id}::uuid AND company_code = ${actor.companyCode} FOR UPDATE`;
      if (!equipment) throw new NotFoundException("Equipment not found");
      if (equipment.status === "RETIRED") throw new UnprocessableEntityException("Retired equipment cannot be maintained");
      if (equipment.maintenance_interval_days == null) throw new UnprocessableEntityException("Equipment has no maintenance interval");
      const before = await tx.maintenanceRecord.findMany({ where: { equipmentId: id, companyCode: actor.companyCode } });
      const previous = effectiveCalibration(before.map((r) => ({ ...r, calibratedAt: r.maintainedAt })));
      if (dto.correctsRecordId) {
        const target = before.find((r) => r.id === dto.correctsRecordId);
        if (!target) throw new UnprocessableEntityException("Corrected maintenance record must belong to this equipment");
        if (before.some((r) => r.correctsRecordId === target.id)) throw new ConflictException("Maintenance record is already corrected");
        if (target.result === "FAIL" && dto.result !== "FAIL" && target.performedBy === actor.actorId) throw new ForbiddenException("A different engineer must correct a failed maintenance to a pass");
        if (!correctionKeepsOrder(before.map((r) => ({ ...r, calibratedAt: r.maintainedAt })), target.id, maintainedAt, new Date())) throw new UnprocessableEntityException("A correction cannot move the record past another maintenance record");
      } else if (previous && maintainedAt.getTime() < previous.calibratedAt.getTime()) {
        throw new UnprocessableEntityException("maintainedAt precedes the current effective maintenance; record a correction instead");
      }
      const dueAt = maintenanceDueAt(dto.result, maintainedAt, equipment.maintenance_interval_days, dto.dueAt ? new Date(dto.dueAt) : undefined);
      const record = await tx.maintenanceRecord.create({ data: { id: uuidv7(), companyCode: actor.companyCode, equipmentId: id, maintainedAt, result: dto.result, dueAt, note: dto.note, performedBy: actor.actorId, correctsRecordId: dto.correctsRecordId, correctionReason: dto.correctionReason } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException("Maintenance record is already corrected") : error; });
      const effective = effectiveCalibration([...before, record].map((r) => ({ ...r, calibratedAt: r.maintainedAt })));
      await tx.equipment.update({ where: { id }, data: { maintenanceResult: effective?.result ?? null, maintenanceDueAt: effective?.dueAt ?? null, version: { increment: 1 } } });
      await this.platform.audit(actor, dto.correctsRecordId ? "MAINTENANCE_CORRECT" : "MAINTENANCE", "Equipment", id, dto.correctionReason?.trim() || undefined, tx,
        { before: { effectiveRecordId: previous?.id ?? null, result: previous?.result ?? null, dueAt: previous?.dueAt ?? null }, after: { record, effectiveRecordId: effective?.id ?? null } });
      return record;
    });
  }

  // 측정 트랜잭션 안에서 호출. 측정 시각과 기록 시각 모두에서 유효해야 한다(소급 입력으로 만료를 우회하지 못하게).
  // FOR UPDATE: 같은 트랜잭션에서 recordUsage가 행을 갱신하므로 FOR SHARE로 시작하면 동시 측정이 교착한다.
  async assertUsable(tx: Prisma.TransactionClient, companyCode: string, equipmentId: string, measuredAt: Date, requireGauge = false) {
    const [row] = await tx.$queryRaw<{ code: string; status: string; category: string; calibration_result: string | null; calibration_due_at: Date | null; maintenance_interval_days: number | null; maintenance_result: string | null; maintenance_due_at: Date | null; usage_limit: number | null; usage_count: number }[]>`SELECT code, status, equipment_category AS category, calibration_result, calibration_due_at, maintenance_interval_days, maintenance_result, maintenance_due_at, usage_limit, usage_count FROM qms.equipment WHERE id = ${equipmentId}::uuid AND company_code = ${companyCode} FOR UPDATE`;
    if (!row) throw new UnprocessableEntityException("Equipment not found");
    // 계측기 필수 특성은 교정 대상(GAUGE)으로만 측정한다. 지그·설비로 교정 게이트를 우회하지 못하게.
    if (requireGauge && row.category !== "GAUGE") throw new UnprocessableEntityException(`Equipment ${row.code} is not a calibrated gauge`);
    const at = new Date(Math.max(measuredAt.getTime(), Date.now()));
    const reason = unusableReason({
      code: row.code, status: row.status, category: row.category, calibrationResult: row.calibration_result, calibrationDueAt: row.calibration_due_at,
      maintenanceIntervalDays: row.maintenance_interval_days, maintenanceResult: row.maintenance_result, maintenanceDueAt: row.maintenance_due_at,
      usageLimit: row.usage_limit, usageCount: row.usage_count,
    }, at);
    if (reason) throw new UnprocessableEntityException(reason);
  }

  // 측정 1건 = 설비 사용 1회. 한도 확인과 증가를 한 UPDATE로 해서 동시 측정이 한도를 넘기지 못하게 한다.
  // ponytail: 사용 횟수 단위는 측정 1건으로 단순화(로트 단위 집계·설비별 가중치는 생략), 필요 시 로트 키 기준 중복 제거로 확장.
  async recordUsage(tx: Prisma.TransactionClient, companyCode: string, equipmentId: string) {
    const updated = await tx.$executeRaw`UPDATE qms.equipment SET usage_count = usage_count + 1 WHERE id = ${equipmentId}::uuid AND company_code = ${companyCode} AND (usage_limit IS NULL OR usage_count < usage_limit)`;
    if (updated === 0) throw new UnprocessableEntityException("Equipment reached its usage limit or was not found");
  }

  listStudies(actor: ActorContext, equipmentId?: string) {
    return this.prisma.msaStudy.findMany({ where: { companyCode: actor.companyCode, equipmentId }, orderBy: { createdAt: "desc" }, take: 200, select: { id: true, equipmentId: true, studyType: true, characteristicCode: true, verdict: true, createdBy: true, createdAt: true } });
  }

  async getStudy(actor: ActorContext, id: string) {
    const study = await this.prisma.msaStudy.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!study) throw new NotFoundException("MSA study not found");
    return study;
  }

  async createStudy(actor: ActorContext, dto: CreateMsaStudyDto) {
    const equipment = await this.prisma.equipment.findFirst({ where: { id: dto.equipmentId, companyCode: actor.companyCode } });
    if (!equipment) throw new UnprocessableEntityException("Equipment not found");
    if (equipment.status === "RETIRED") throw new UnprocessableEntityException("Retired equipment cannot be studied");
    let input: Prisma.InputJsonValue, result: Record<string, unknown>, verdict: string;
    if (dto.studyType === "TYPE1") {
      if (dto.tolerance === undefined || dto.reference === undefined || !dto.values) throw new UnprocessableEntityException("TYPE1 needs tolerance, reference and values");
      input = { tolerance: dto.tolerance, reference: dto.reference, values: dto.values };
      const r = type1Study({ reference: dto.reference, tolerance: dto.tolerance, values: dto.values, resolution: equipment.resolution ? Number(equipment.resolution) : null });
      result = r; verdict = r.capable ? "CAPABLE" : "NOT_CAPABLE";
    } else {
      if (!dto.observations) throw new UnprocessableEntityException("GRR needs observations");
      input = { tolerance: dto.tolerance ?? null, observations: dto.observations.map((o) => ({ part: o.part, operator: o.operator, value: o.value })) };
      const r = gageRnR(dto.observations, dto.tolerance);
      result = r; verdict = r.verdict;
    }
    return this.prisma.$transaction(async (tx) => {
      const study = await tx.msaStudy.create({ data: { id: uuidv7(), companyCode: actor.companyCode, equipmentId: equipment.id, studyType: dto.studyType, characteristicCode: dto.characteristicCode, input, result: result as Prisma.InputJsonValue, verdict, createdBy: actor.actorId } });
      await this.platform.audit(actor, "MSA_STUDY", "Equipment", equipment.id, undefined, tx, { after: { studyId: study.id, studyType: dto.studyType, characteristicCode: dto.characteristicCode ?? null, verdict } });
      return study;
    });
  }
}
