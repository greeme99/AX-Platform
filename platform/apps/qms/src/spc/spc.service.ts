// 측정 즉시 SPC 규칙을 판정해 신호·TREND NCR을 같은 트랜잭션에 남기고, 관리도·공정능력·신호 조회와 확인을 제공한다(DEC-QMS-WEB-018).
import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { analyticsRange, bucketKey } from "../defect/defect.policy";
import { PrismaService } from "../prisma/prisma";
import type { AttributeChartQueryDto, SignalQueryDto } from "./spc.dto";
import { attributeChart, capability, effectiveSeries, evaluateMeasurement, MIN_POINTS, SPC_WINDOW, variableChart, type SeriesItem, type SpcConfig } from "./spc.policy";

export type SpcCharacteristic = { code: string; name?: string; unit?: string; valueType: string; lowerSpecLimit?: string; upperSpecLimit?: string; spc?: SpcConfig };
type Tx = Prisma.TransactionClient | PrismaService;
const MAX_ATTRIBUTE_LOTS = 20_000;
type LotForSpc = { id: string; companyCode: string; specificationId: string; specificationSnapshot: unknown; sourceReference: unknown };

const num = (value?: string) => (value === undefined || value === null || value === "" ? undefined : Number(value));
const characteristicsOf = (snapshot: unknown) => ((snapshot as { characteristics?: SpcCharacteristic[] } | null)?.characteristics ?? []);

@Injectable()
export class SpcService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  // 같은 검사기준 코드(개정 무관)·특성의 최근 측정 계열. 정정된 원 측정은 뺀다.
  private async series(tx: Tx, companyCode: string, specificationCode: string, characteristicCode: string, config: Pick<SpcConfig, "chart" | "subgroupSize">): Promise<SeriesItem[]> {
    const take = SPC_WINDOW * (config.chart === "XBAR_R" ? config.subgroupSize ?? 5 : 1) * 2;
    const rows = await tx.measurement.findMany({ where: { characteristicCode, numericValue: { not: null }, inspectionLot: { companyCode, specification: { code: specificationCode } } }, orderBy: [{ measuredAt: "desc" }, { createdAt: "desc" }], take, select: { id: true, inspectionLotId: true, numericValue: true, measuredAt: true, createdAt: true, correctsMeasurementId: true } });
    return effectiveSeries(rows).map((row) => ({ measurementId: row.id, inspectionLotId: row.inspectionLotId, value: Number(row.numericValue), measuredAt: row.measuredAt }));
  }

  // 측정 트랜잭션 안에서 호출한다. 위반이 없거나 SPC 미사용 특성이면 null.
  async evaluate(tx: Prisma.TransactionClient, actor: ActorContext, lot: LotForSpc, measurement: { id: string; characteristicCode: string; numericValue: unknown }) {
    const characteristic = characteristicsOf(lot.specificationSnapshot).find((item) => item.code === measurement.characteristicCode);
    const config = characteristic?.spc;
    if (!characteristic || !config?.enabled || measurement.numericValue === null || measurement.numericValue === undefined) return null;
    // 같은 Lot의 동시 측정을 직렬화해 TREND NCR이 Lot·특성당 1건만 생기게 한다.
    await tx.$queryRaw`SELECT id FROM qms.inspection_lots WHERE id = ${lot.id}::uuid FOR UPDATE`;
    const spec = await tx.inspectionSpecification.findUniqueOrThrow({ where: { id: lot.specificationId }, select: { code: true } });
    const hit = evaluateMeasurement(await this.series(tx, actor.companyCode, spec.code, characteristic.code, config), config, measurement.id);
    if (!hit) return null;
    let nonconformanceId: string | undefined;
    if (config.action === "NCR") {
      const prior = await tx.spcSignal.findFirst({ where: { companyCode: actor.companyCode, inspectionLotId: lot.id, characteristicCode: characteristic.code, nonconformanceId: { not: null } }, select: { nonconformanceId: true } });
      nonconformanceId = prior?.nonconformanceId ?? undefined;
      if (!nonconformanceId) {
        nonconformanceId = uuidv7();
        await tx.nonconformance.create({ data: { id: nonconformanceId, companyCode: actor.companyCode, sourceType: "TREND", severity: "MAJOR", description: `SPC signal on ${spec.code}/${characteristic.code}: Nelson rule ${hit.point.rules.join(", ")} (value ${hit.point.value}, CL ${hit.center.toFixed(4)}, UCL ${hit.ucl.toFixed(4)}, LCL ${hit.lcl.toFixed(4)})`, inspectionLotId: lot.id, affectedReference: lot.sourceReference as Prisma.InputJsonValue, raisedBy: actor.actorId } });
        await this.platform.audit(actor, "CREATE", "Nonconformance", nonconformanceId, `SPC ${spec.code}/${characteristic.code}`, tx);
        await this.platform.event("com.ax.qms.nonconformance.raised.v1", { nonconformanceId, inspectionLotId: lot.id, companyCode: actor.companyCode }, tx);
      }
    }
    const signal = await tx.spcSignal.create({ data: { id: uuidv7(), companyCode: actor.companyCode, specificationCode: spec.code, characteristicCode: characteristic.code, inspectionLotId: lot.id, measurementId: measurement.id, chart: config.chart, rules: hit.point.rules, value: hit.point.value, centerLine: hit.center, ucl: hit.ucl, lcl: hit.lcl, action: config.action, nonconformanceId } });
    await this.platform.audit(actor, "SPC_SIGNAL", "InspectionLot", lot.id, `${characteristic.code} rules=${hit.point.rules.join(",")} action=${config.action}`, tx);
    return signal;
  }

  // GATE 신호가 미확인이면 Lot 완료를 막는다.
  async assertNoGate(companyCode: string, inspectionLotId: string, tx: Tx = this.prisma) {
    const open = await tx.spcSignal.count({ where: { companyCode, inspectionLotId, status: "OPEN", action: "GATE" } });
    if (open) throw new ConflictException(`${open} unresolved SPC signal(s) block lot completion; acknowledge them first`);
  }

  async listCharacteristics(actor: ActorContext) {
    const specs = await this.prisma.inspectionSpecification.findMany({ where: { companyCode: actor.companyCode, status: "ACTIVE" }, select: { id: true, code: true, revision: true, characteristics: true }, orderBy: { code: "asc" }, take: 1000 });
    return specs.flatMap((spec) => characteristicsOf({ characteristics: spec.characteristics }).filter((item) => item.valueType === "NUMERIC").map((item) => ({ specificationId: spec.id, specificationCode: spec.code, revision: spec.revision, characteristicCode: item.code, name: item.name ?? item.code, unit: item.unit ?? null, lowerSpecLimit: item.lowerSpecLimit ?? null, upperSpecLimit: item.upperSpecLimit ?? null, spc: item.spc?.enabled ? item.spc : null })));
  }

  // 특성 설정은 같은 코드의 ACTIVE 기준(없으면 최신 개정)에서 읽는다. SPC 미설정 수치 특성은 I-MR로 보여주기만 한다.
  async variableChart(actor: ActorContext, specificationCode: string, characteristicCode: string) {
    const pick = (status?: "ACTIVE") => this.prisma.inspectionSpecification.findFirst({ where: { companyCode: actor.companyCode, code: specificationCode, status }, orderBy: { createdAt: "desc" }, select: { revision: true, characteristics: true } });
    const active = (await pick("ACTIVE")) ?? (await pick());
    const characteristic = characteristicsOf({ characteristics: active?.characteristics }).find((item) => item.code === characteristicCode && item.valueType === "NUMERIC");
    if (!active || !characteristic) throw new NotFoundException("Numeric characteristic not found");
    const config = characteristic.spc?.enabled ? characteristic.spc : { enabled: false, chart: "IMR" as const, action: "WARN" as const };
    const series = await this.series(this.prisma, actor.companyCode, specificationCode, characteristicCode, config);
    const chart = variableChart(series, config);
    const lsl = num(characteristic.lowerSpecLimit), usl = num(characteristic.upperSpecLimit);
    return {
      specificationCode, revision: active.revision, characteristicCode, name: characteristic.name ?? characteristicCode, unit: characteristic.unit ?? null,
      chart: config.chart, subgroupSize: config.chart === "XBAR_R" ? config.subgroupSize ?? 5 : 1, spcEnabled: config.enabled, action: config.enabled ? config.action : null,
      lowerSpecLimit: lsl ?? null, upperSpecLimit: usl ?? null, minPoints: MIN_POINTS, rulesEvaluated: chart.points.length >= MIN_POINTS,
      limits: chart.limits ? { center: chart.limits.x.center, ucl: chart.limits.x.ucl, lcl: chart.limits.x.lcl } : null,
      spreadLimits: chart.limits ? chart.limits.spread : null,
      capability: chart.limits ? capability(chart.values ?? [], chart.limits.sigmaWithin, lsl, usl) : null,
      points: chart.points,
    };
  }

  // 계수형: 기간 내 완료 Lot을 구간별로 묶는다. P·NP = 불합격 Lot 비율·수, C = 그 Lot들의 NCR 수, U = Lot당 NCR 수.
  // ponytail: Lot 완료 시각은 updatedAt으로 본다(완료 뒤 Lot은 바뀌지 않음). 완료 시각 컬럼이 필요해지면 추가한다.
  async attributeChart(actor: ActorContext, query: AttributeChartQueryDto) {
    const { start, end } = analyticsRange(query.from, query.to);
    const bucket = query.bucket ?? "week";
    const lots = await this.prisma.inspectionLot.findMany({ where: { companyCode: actor.companyCode, status: "COMPLETED", updatedAt: { gte: start, lte: end }, specification: { code: query.specificationCode } }, select: { id: true, decision: true, updatedAt: true }, take: MAX_ATTRIBUTE_LOTS + 1 });
    // ponytail: 바인드 변수 한도(32767) 안에서 메모리 집계. 더 크면 기간을 줄이게 한다. 업그레이드 경로는 SQL 집계(P11).
    if (lots.length > MAX_ATTRIBUTE_LOTS) throw new UnprocessableEntityException(`More than ${MAX_ATTRIBUTE_LOTS} lots in range; narrow the period`);
    const ncrCounts = query.type === "C" || query.type === "U"
      ? new Map((await this.prisma.nonconformance.groupBy({ by: ["inspectionLotId"], where: { companyCode: actor.companyCode, inspectionLotId: { in: lots.map((lot) => lot.id) } }, _count: { _all: true } })).map((row) => [row.inspectionLotId, row._count._all]))
      : new Map<string | null, number>();
    const samples = new Map<string, { bucket: string; n: number; count: number }>();
    for (const lot of lots) {
      const key = bucketKey(lot.updatedAt, bucket);
      const sample = samples.get(key) ?? { bucket: key, n: 0, count: 0 };
      sample.n += 1;
      sample.count += query.type === "P" || query.type === "NP" ? (lot.decision === "FAIL" ? 1 : 0) : ncrCounts.get(lot.id) ?? 0;
      samples.set(key, sample);
    }
    const chart = attributeChart(query.type, [...samples.values()].sort((a, b) => a.bucket.localeCompare(b.bucket)));
    return { specificationCode: query.specificationCode, type: query.type, bucket, from: start.toISOString(), to: end.toISOString(), lots: lots.length, ...chart };
  }

  listSignals(actor: ActorContext, query: SignalQueryDto) {
    return this.prisma.spcSignal.findMany({ where: { companyCode: actor.companyCode, status: query.status, inspectionLotId: query.inspectionLotId, specificationCode: query.specificationCode }, orderBy: { createdAt: "desc" }, take: 200 });
  }

  async acknowledge(actor: ActorContext, id: string, rawVersion: string | undefined, note: string) {
    const expected = parseVersion(rawVersion);
    // 직무분리. 신호를 일으킨 측정을 기록한 사람은 그 신호를 확인할 수 없다.
    const signal = await this.prisma.spcSignal.findFirst({ where: { id, companyCode: actor.companyCode }, select: { measurementId: true } });
    if (!signal) throw new NotFoundException("SPC signal not found");
    const measurement = await this.prisma.measurement.findUnique({ where: { id: signal.measurementId }, select: { measuredBy: true } });
    if (measurement?.measuredBy === actor.actorId) throw new ForbiddenException("The person who recorded the measurement cannot acknowledge its SPC signal");
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.spcSignal.updateMany({ where: { id, companyCode: actor.companyCode, version: expected, status: "OPEN" }, data: { status: "ACKNOWLEDGED", acknowledgedBy: actor.actorId, acknowledgedAt: new Date(), acknowledgementNote: note, version: { increment: 1 } } });
      if (result.count !== 1) {
        const exists = await tx.spcSignal.count({ where: { id, companyCode: actor.companyCode } });
        throw exists ? new ConflictException("Version conflict or signal already acknowledged") : new NotFoundException("SPC signal not found");
      }
      await this.platform.audit(actor, "ACKNOWLEDGE", "SpcSignal", id, note, tx);
      return tx.spcSignal.findFirstOrThrow({ where: { id, companyCode: actor.companyCode } });
    });
  }
}
