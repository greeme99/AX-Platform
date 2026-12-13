// P12 신뢰성 시험 계획·실행·불합격 NCR 자동 연결과 고장모드 Pareto 집계를 수행한다.
import { Injectable } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService, problem } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { CreateReliabilityPlanDto, RecordReliabilityRunDto } from "./reliability.dto";
import { buildFailureModePareto, computeNextDueAt, evaluateReliabilityRun } from "./reliability.policy";

@Injectable()
export class ReliabilityService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  listPlans(actor: ActorContext, status?: string) {
    return this.prisma.reliabilityTestPlan.findMany({
      where: { companyCode: actor.companyCode, status: status || undefined },
      include: { runs: { orderBy: { testedAt: "desc" }, take: 5 } },
      orderBy: { nextDueAt: "asc" },
    });
  }

  listDuePlans(actor: ActorContext, withinDays = 14) {
    const cutoff = new Date(Date.now() + Math.max(0, withinDays) * 86_400_000);
    return this.prisma.reliabilityTestPlan.findMany({
      where: { companyCode: actor.companyCode, status: "ACTIVE", nextDueAt: { lte: cutoff } },
      orderBy: { nextDueAt: "asc" },
    });
  }

  async createPlan(actor: ActorContext, dto: CreateReliabilityPlanDto) {
    return this.prisma.$transaction(async (tx) => {
      const plan = await tx.reliabilityTestPlan.create({
        data: {
          id: uuidv7(),
          companyCode: actor.companyCode,
          planNo: dto.planNo,
          productId: dto.productId,
          testType: dto.testType,
          title: dto.title,
          intervalDays: dto.intervalDays,
          sampleSize: dto.sampleSize,
          acceptanceCriteria: dto.acceptanceCriteria,
          nextDueAt: new Date(dto.nextDueAt),
          createdBy: actor.actorId,
        },
      });
      await this.platform.audit(actor, "CREATE", "ReliabilityTestPlan", plan.id, undefined, tx);
      return plan;
    });
  }

  async recordRun(actor: ActorContext, planId: string, dto: RecordReliabilityRunDto) {
    const plan = await this.prisma.reliabilityTestPlan.findFirst({ where: { id: planId, companyCode: actor.companyCode } });
    if (!plan) throw problem(404, "Reliability test plan not found");
    if (plan.status !== "ACTIVE") throw problem(409, "Reliability test plan is not ACTIVE");
    const decision = evaluateReliabilityRun(plan.sampleSize, dto.sampleTested, dto.failedCount, dto.failureMode);
    const testedAt = new Date(dto.testedAt);
    const nextDueAt = computeNextDueAt(testedAt, plan.intervalDays);

    return this.prisma.$transaction(async (tx) => {
      let ncrId: string | undefined;
      if (decision === "FAIL") {
        ncrId = uuidv7();
        await tx.nonconformance.create({
          data: {
            id: ncrId,
            companyCode: actor.companyCode,
            sourceType: "RELIABILITY",
            severity: "MAJOR",
            description: `Reliability test ${plan.planNo} (${dto.runNo}) failed: ${dto.failureMode} (${dto.failedCount}/${dto.sampleTested})`,
            affectedReference: { reliabilityPlanId: plan.id, planNo: plan.planNo, productId: plan.productId, runNo: dto.runNo },
            quantity: dto.failedCount,
            raisedBy: actor.actorId,
          },
        });
        await this.platform.event("com.ax.qms.nonconformance.raised.v1", { nonconformanceId: ncrId, reliabilityPlanId: plan.id, companyCode: actor.companyCode }, tx);
      }
      const run = await tx.reliabilityTestRun.create({
        data: {
          id: uuidv7(),
          companyCode: actor.companyCode,
          planId: plan.id,
          runNo: dto.runNo,
          sampleTested: dto.sampleTested,
          failedCount: dto.failedCount,
          failureMode: dto.failureMode,
          decision,
          ncrId,
          notes: dto.notes,
          testedBy: actor.actorId,
          testedAt,
        },
      });
      await tx.reliabilityTestPlan.update({ where: { id: plan.id }, data: { nextDueAt, version: { increment: 1 } } });
      await this.platform.audit(actor, "RECORD_RUN", "ReliabilityTestPlan", plan.id, `${dto.runNo}:${decision}`, tx);
      return run;
    });
  }

  async pareto(actor: ActorContext) {
    const runs = await this.prisma.reliabilityTestRun.findMany({
      where: { companyCode: actor.companyCode, failedCount: { gt: 0 } },
      select: { failedCount: true, failureMode: true },
    });
    return buildFailureModePareto(runs);
  }
}
