// P12 제품 신뢰성 보증의 판정·주기·집계 규칙을 순수 함수로 고정한다(DEC-QMS-WEB-038).
import { UnprocessableEntityException } from "@nestjs/common";

export const TEST_TYPES = ["ORT", "ENVIRONMENTAL", "LIFE"] as const;
export const PLAN_STATUSES = ["DRAFT", "PENDING_APPROVAL", "ACTIVE", "SUPERSEDED", "REJECTED"] as const;
export type DueState = "OK" | "DUE_SOON" | "OVERDUE";
export const DUE_SOON_DAYS = 7;
const DAY_MS = 86_400_000;

export interface PlanItem { itemNo: string; testType: string; name: string; condition: string; intervalDays: number; sampleSize: number; allowedFailures: number }
export interface Failure { defectCode: string; count: number }

// 항목 번호 중복은 422(결과가 항목 번호로 식별되므로).
export function assertUniqueItems(items: { itemNo: string }[]) {
  const dup = items.filter((v, i) => items.findIndex((x) => x.itemNo === v.itemNo) !== i).map((i) => i.itemNo);
  if (dup.length) throw new UnprocessableEntityException(`Duplicate itemNo: ${[...new Set(dup)].join(", ")}`);
}

// 고장 코드 중복·합계 > 시료 수는 422. 합계를 돌려준다.
export function totalFailures(failures: Failure[], sampleSize: number): number {
  const codes = failures.map((f) => f.defectCode);
  if (new Set(codes).size !== codes.length) throw new UnprocessableEntityException("Failure defectCode must not repeat");
  const total = failures.reduce((sum, f) => sum + f.count, 0);
  if (total > sampleSize) throw new UnprocessableEntityException("Total failures cannot exceed sampleSize");
  return total;
}

// 허용 고장 수와 같으면 합격, 초과(허용+1)부터 불합격.
export const judgeReliability = (total: number, allowedFailures: number): "PASS" | "FAIL" => (total > allowedFailures ? "FAIL" : "PASS");

// 다음 예정일 = 마지막 시험일(없으면 계획 승인일) + 주기(일).
export const nextDueAt = (lastTestedAt: Date | null | undefined, approvedAt: Date, intervalDays: number) => new Date((lastTestedAt ?? approvedAt).getTime() + intervalDays * DAY_MS);

// 예정일이 지났으면 OVERDUE, 7일 이내면 DUE_SOON.
export function dueState(due: Date, now: Date): DueState {
  const left = due.getTime() - now.getTime();
  return left < 0 ? "OVERDUE" : left <= DUE_SOON_DAYS * DAY_MS ? "DUE_SOON" : "OK";
}

// 고장 코드별 건수 내림차순(동률은 코드 오름차순).
export function pareto(rows: { failures: Failure[] }[]): { defectCode: string; count: number }[] {
  const sum = new Map<string, number>();
  for (const r of rows) for (const f of r.failures) sum.set(f.defectCode, (sum.get(f.defectCode) ?? 0) + f.count);
  return [...sum].map(([defectCode, count]) => ({ defectCode, count })).sort((a, b) => b.count - a.count || a.defectCode.localeCompare(b.defectCode));
}

// 현장 고장 시각은 미래일 수 없다(시계 오차 5분 허용). 위반은 422(DEC-QMS-WEB-055-1).
export function assertFailedAtNotFuture(failedAt: Date, now: Date) {
  if (failedAt.getTime() > now.getTime() + 300_000) throw new UnprocessableEntityException("failedAt cannot be in the future");
}

// DEC-QMS-WEB-055-2. 현장 고장 기간 통계(점추정). MTBF=총 가동시간÷고장 수(고장 0건이면 null), 고장률=고장 수÷총 가동시간, FIT=10^9시간당 고장 수,
// MTTR=수리시간이 있는 고장의 평균(시간, 없으면 null). ponytail: 신뢰구간 없음, 지수분포(상수 고장률) 가정 — 필요 시 카이제곱 하한·상한으로 확장.
export const TOTAL_HOURS_MAX = 1_000_000_000;
export const STATS_MAX_FAILURES = 5000;
const round2 = (v: number) => Math.round(v * 100) / 100;
export function fieldStats(failures: { repairMinutes: number | null; defectCode: string | null }[], totalHours: number) {
  const n = failures.length;
  const repairs = failures.filter((f): f is { repairMinutes: number; defectCode: string | null } => f.repairMinutes !== null);
  const byCode = new Map<string | null, number>();
  for (const f of failures) byCode.set(f.defectCode, (byCode.get(f.defectCode) ?? 0) + 1);
  return {
    failureCount: n,
    mtbfHours: n ? round2(totalHours / n) : null,
    failureRatePerHour: n / totalHours,
    fit: round2((n / totalHours) * 1e9),
    mttrHours: repairs.length ? round2(repairs.reduce((s, f) => s + f.repairMinutes, 0) / repairs.length / 60) : null,
    repairSamples: repairs.length,
    byDefectCode: [...byCode].map(([defectCode, count]) => ({ defectCode, count })).sort((a, b) => b.count - a.count || (a.defectCode === null ? 1 : b.defectCode === null ? -1 : a.defectCode.localeCompare(b.defectCode))), // 동률은 코드 오름차순, 코드 없음은 마지막
  };
}
