// P12 제품 신뢰성 보증(ORT·환경·수명 시험)의 판정, 주기 계산, 고장모드 Pareto 순수 정책을 고정한다.
import { UnprocessableEntityException } from "@nestjs/common";

export function evaluateReliabilityRun(sampleSize: number, sampleTested: number, failedCount: number, failureMode?: string) {
  if (sampleTested < sampleSize) {
    throw new UnprocessableEntityException(`At least ${sampleSize} samples must be tested (tested ${sampleTested})`);
  }
  if (failedCount < 0 || failedCount > sampleTested) {
    throw new UnprocessableEntityException("failedCount must be between 0 and sampleTested");
  }
  if (failedCount > 0 && !failureMode?.trim()) {
    throw new UnprocessableEntityException("failureMode is required when failedCount > 0");
  }
  return (failedCount === 0 ? "PASS" : "FAIL") as "PASS" | "FAIL";
}

export function computeNextDueAt(testedAt: Date, intervalDays: number) {
  if (!Number.isInteger(intervalDays) || intervalDays < 1) {
    throw new UnprocessableEntityException("intervalDays must be a positive integer");
  }
  return new Date(testedAt.getTime() + intervalDays * 86_400_000);
}

export function buildFailureModePareto(runs: Array<{ failedCount: number; failureMode?: string | null }>) {
  const counts = new Map<string, number>();
  let total = 0;
  for (const r of runs) {
    if (r.failedCount <= 0) continue;
    const key = r.failureMode?.trim() || "UNSPECIFIED";
    counts.set(key, (counts.get(key) ?? 0) + r.failedCount);
    total += r.failedCount;
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  let cumulative = 0;
  return sorted.map(([failureMode, failedCount]) => {
    cumulative += failedCount;
    return {
      failureMode,
      failedCount,
      sharePct: total > 0 ? Math.round((failedCount / total) * 1000) / 10 : 0,
      cumulativePct: total > 0 ? Math.round((cumulative / total) * 1000) / 10 : 0,
    };
  });
}
