// ISO 2859-1 계획 결정(Lot 생성), 결과 반영·전환(Lot 완료 트랜잭션), 수동 전환과 검사 주기를 처리한다(DEC-QMS-WEB-025).
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { PlanQueryDto, ScheduleQueryDto, StateQueryDto } from "./sampling.dto";
import { acOneStepTighter, INITIAL_STATE, manualTransition, nextState, samplingPlan, schedule, type SamplingConfig, type SamplingPlan, type Severity, type SwitchingState } from "./sampling.policy";

type Tx = Prisma.TransactionClient | PrismaService;
type StateRow = { id: string; severity: string; recent: boolean[]; consecutiveAccepted: number; switchingScore: number; tightenedRejected: number; version: number };
const toState = (row: StateRow | null): SwitchingState => (row ? { severity: row.severity as Severity, recent: row.recent, consecutiveAccepted: row.consecutiveAccepted, switchingScore: row.switchingScore, tightenedRejected: row.tightenedRejected } : INITIAL_STATE);

@Injectable()
export class SamplingService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  preview(query: PlanQueryDto) { return samplingPlan(query.lotSize, query.level, query.aql, query.severity ?? "NORMAL"); }

  // Lot 생성 시 현재 엄격도로 계획을 정한다. 샘플링 미설정 기준이면 null, 검사 중지 상태면 409.
  async planFor(companyCode: string, specification: { code: string; sampling: unknown }, quantity: string | undefined): Promise<SamplingPlan | null> {
    const config = specification.sampling as SamplingConfig | null;
    if (!config) return null;
    const lotSize = Number(quantity);
    if (!quantity || !Number.isInteger(lotSize) || lotSize < 1) throw new UnprocessableEntityException("Lot quantity (a positive integer) is required for ISO 2859-1 sampling");
    const state = toState(await this.prisma.samplingState.findUnique({ where: { companyCode_specificationCode: { companyCode, specificationCode: specification.code } } }));
    if (state.severity === "DISCONTINUED") throw new ConflictException("Acceptance inspection is discontinued for this specification; resume on tightened inspection after supplier corrective action");
    return samplingPlan(lotSize, config.level, config.aql, state.severity);
  }

  // Lot 완료 트랜잭션 안에서 결과를 전환 상태에 반영한다. Lot 계획의 엄격도가 현재 상태와 다르면(전환 전 생성된 Lot) 반영하지 않는다.
  async recordOutcome(tx: Prisma.TransactionClient, actor: ActorContext, specificationCode: string, plan: SamplingPlan, nonconforming: number) {
    await tx.samplingState.upsert({ where: { companyCode_specificationCode: { companyCode: actor.companyCode, specificationCode } }, create: { id: uuidv7(), companyCode: actor.companyCode, specificationCode, recent: [] }, update: {} });
    const [row] = await tx.$queryRaw<StateRow[]>`SELECT id, severity, recent, consecutive_accepted AS "consecutiveAccepted", switching_score AS "switchingScore", tightened_rejected AS "tightenedRejected", version FROM qms.sampling_states WHERE company_code = ${actor.companyCode} AND specification_code = ${specificationCode} FOR UPDATE`;
    const current = toState(row);
    if (current.severity !== plan.severity) return { applied: false, state: current };
    const next = nextState(current, { accepted: nonconforming <= plan.ac, ac: plan.ac, nonconforming, acOneStepTighter: acOneStepTighter(plan) });
    await tx.samplingState.update({ where: { id: row.id }, data: { ...next, version: { increment: 1 } } });
    if (next.severity !== current.severity) await this.platform.audit(actor, "SAMPLING_SWITCH", "SamplingState", row.id, `${current.severity} -> ${next.severity} (automatic)`, tx);
    return { applied: true, state: next };
  }

  listStates(actor: ActorContext, query: StateQueryDto) {
    return this.prisma.samplingState.findMany({ where: { companyCode: actor.companyCode, specificationCode: query.specificationCode }, orderBy: { updatedAt: "desc" }, take: 500 });
  }

  // 책임자 승인 전환. 보통→수월한(전환 점수 30 이상), 수월한→보통, 중지→까다로운(시정조치 후 재개).
  async transition(actor: ActorContext, id: string, rawVersion: string | undefined, to: Severity, reason: string) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.samplingState.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!row) throw new NotFoundException("Sampling state not found");
      if (row.version !== expected) throw new ConflictException("Version conflict");
      const next = manualTransition(toState(row), to);
      const updated = await tx.samplingState.updateMany({ where: { id, version: expected }, data: { ...next, version: { increment: 1 } } });
      if (updated.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, "SAMPLING_SWITCH", "SamplingState", id, `${row.severity} -> ${to}: ${reason}`, tx);
      return tx.samplingState.findFirstOrThrow({ where: { id, companyCode: actor.companyCode } });
    });
  }

  // 검사 주기. 마지막 검사 Lot(같은 기준 코드) 생성 시각과 호출자가 넘긴 생산 수량으로 다음 검사 시점을 계산한다.
  async schedule(actor: ActorContext, query: ScheduleQueryDto) {
    const spec = await this.prisma.inspectionSpecification.findFirst({ where: { companyCode: actor.companyCode, code: query.specificationCode, status: "ACTIVE" }, select: { sampling: true } });
    const config = spec?.sampling as SamplingConfig | null | undefined;
    if (!config) throw new NotFoundException("Active specification with sampling settings not found");
    const last = await this.prisma.inspectionLot.findFirst({ where: { companyCode: actor.companyCode, specification: { code: query.specificationCode } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    return { specificationCode: query.specificationCode, everyMinutes: config.everyMinutes ?? null, everyUnits: config.everyUnits ?? null, ...schedule(config, last?.createdAt ?? null, new Date(), query.producedSinceLast) };
  }
}
