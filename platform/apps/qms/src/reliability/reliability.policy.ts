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
