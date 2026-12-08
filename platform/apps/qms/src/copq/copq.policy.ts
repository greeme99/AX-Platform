// 품질비용(COPQ, DEC-QMS-WEB-045)의 순수 규칙: 비용 요소→PAF 분류, 월(YYYY-MM) 계산, 단가 계산, 역분개, 구상 회수, 집계.
import { UnprocessableEntityException } from "@nestjs/common";

export const CATEGORIES = ["PREVENTION", "APPRAISAL", "INTERNAL_FAILURE", "EXTERNAL_FAILURE"] as const;
export type Category = (typeof CATEGORIES)[number];
// 고정 비용 요소 코드 → PAF 분류.
export const ELEMENTS: Record<string, Category> = {
  QUALITY_PLANNING: "PREVENTION", TRAINING: "PREVENTION", SUPPLIER_DEVELOPMENT: "PREVENTION", PREVENTIVE_MAINTENANCE: "PREVENTION", PREVENTION_OTHER: "PREVENTION",
  INCOMING_INSPECTION: "APPRAISAL", PROCESS_INSPECTION: "APPRAISAL", FINAL_INSPECTION: "APPRAISAL", CALIBRATION: "APPRAISAL", RELIABILITY_TEST: "APPRAISAL", QUALITY_AUDIT: "APPRAISAL", APPRAISAL_OTHER: "APPRAISAL",
  SCRAP: "INTERNAL_FAILURE", REWORK: "INTERNAL_FAILURE", REINSPECTION: "INTERNAL_FAILURE", DOWNGRADE: "INTERNAL_FAILURE", DOWNTIME: "INTERNAL_FAILURE", INTERNAL_FAILURE_OTHER: "INTERNAL_FAILURE",
  WARRANTY: "EXTERNAL_FAILURE", RETURN_FREIGHT: "EXTERNAL_FAILURE", CUSTOMER_SORTING: "EXTERNAL_FAILURE", CLAIM_PENALTY: "EXTERNAL_FAILURE", FIELD_SERVICE: "EXTERNAL_FAILURE", EXTERNAL_FAILURE_OTHER: "EXTERNAL_FAILURE",
};
export const ELEMENT_CODES = Object.keys(ELEMENTS);
export const RATE_KINDS = ["PRODUCT_UNIT", "LABOR_HOUR"] as const;
export const SOURCE_TYPES = ["NCR", "COMPLAINT", "SCAR", "INSPECTION_LOT", "NONE"] as const;
export const BASES = ["MANUAL", "STANDARD_RATE"] as const;
export const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
export const MAX_RANGE_MONTHS = 24;

// Asia/Seoul 기준 현재 월.
export function currentPeriod(now = new Date()) {
  return new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 7);
}
// 그 달의 마지막 날(UTC 자정 Date, @db.Date 비교용). 단가는 그 달 말일까지 발효된 최근 값.
export function periodEnd(period: string) {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0));
}
export function addMonths(period: string, n: number) {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}
export function periodRange(from: string | undefined, to: string | undefined, now = new Date()) {
  const end = to ?? currentPeriod(now);
  const start = from ?? addMonths(end, -11);
  if (start > end) throw new UnprocessableEntityException("from must not be after to");
  const months: string[] = [];
  for (let p = start; p <= end; p = addMonths(p, 1)) {
    months.push(p);
    if (months.length > MAX_RANGE_MONTHS) throw new UnprocessableEntityException(`The range cannot exceed ${MAX_RANGE_MONTHS} months`);
  }
  return months;
}
export function assertNotFuture(period: string, now = new Date()) {
  if (period > currentPeriod(now)) throw new UnprocessableEntityException(`Period ${period} is in the future`);
}

// 소수 2자리 반올림.
export const round2 = (n: number) => Math.round(n * 100) / 100;

// 금액 결정. MANUAL: amount 필수. STANDARD_RATE: quantity(제품 단가) 또는 hours(공수 단가) 중 정확히 하나.
export function resolveAmount(input: { basis: string; amount?: number; quantity?: number; hours?: number; productId?: string }) {
  if (input.basis === "MANUAL") {
    if (input.amount === undefined) throw new UnprocessableEntityException("amount is required for MANUAL basis");
    return { amount: input.amount, rateKind: null };
  }
  if (input.amount !== undefined) throw new UnprocessableEntityException("amount is computed for STANDARD_RATE basis");
  if ((input.quantity === undefined) === (input.hours === undefined)) throw new UnprocessableEntityException("STANDARD_RATE needs exactly one of quantity or hours");
  if (input.quantity !== undefined && !input.productId) throw new UnprocessableEntityException("productId is required to price a quantity");
  return { amount: undefined, rateKind: input.quantity !== undefined ? ("PRODUCT_UNIT" as const) : ("LABOR_HOUR" as const) };
}
export const scopeKey = (kind: string, productId?: string | null) => `${kind}:${productId ?? "-"}`;

// 역분개 가능 여부. 역분개 기록은 다시 역분개할 수 없다.
export function assertReversible(entry: { reversesId: string | null }) {
  if (entry.reversesId) throw new UnprocessableEntityException("A reversal entry cannot be reversed");
}

// 구상 회수: 누적 회수액은 청구액을 넘을 수 없다. 같으면 SETTLED.
export function applyRecovery(claimed: number, recovered: number, amount: number) {
  const next = round2(recovered + amount);
  if (next > claimed) throw new UnprocessableEntityException(`Recovered amount ${next} exceeds claimed amount ${claimed}`);
  return { recovered: next, settled: next === claimed };
}

// 월별 분류 합계·매출 대비 %. ratio는 매출이 없거나 0이면 null.
export function monthlySummary(months: string[], rows: { period: string; category: string; amount: number }[], periods: { period: string; revenue: number | null; status: string }[]) {
  return months.map((period) => {
    const sum = (c: Category) => round2(rows.filter((r) => r.period === period && r.category === c).reduce((s, r) => s + r.amount, 0));
    const [prevention, appraisal, internalFailure, externalFailure] = CATEGORIES.map(sum);
    const total = round2(prevention + appraisal + internalFailure + externalFailure);
    const p = periods.find((x) => x.period === period);
    const revenue = p?.revenue ?? null;
    return { period, prevention, appraisal, internalFailure, externalFailure, total, revenue, ratio: revenue ? round2((total / revenue) * 100) : null, closed: p?.status === "CLOSED" };
  });
}

// 실패 비용 Pareto(금액 내림차순, 누적 %). 0 이하 합계는 뺀다.
export function pareto(rows: { key: string | null; amount: number }[], limit = 10) {
  const totals = new Map<string, number>();
  for (const r of rows) if (r.key) totals.set(r.key, (totals.get(r.key) ?? 0) + r.amount);
  const sorted = [...totals].map(([key, amount]) => ({ key, amount: round2(amount) })).filter((r) => r.amount > 0).sort((a, b) => b.amount - a.amount || a.key.localeCompare(b.key));
  const grand = sorted.reduce((s, r) => s + r.amount, 0);
  let acc = 0;
  return sorted.slice(0, limit).map((r) => { acc += r.amount; return { ...r, cumulativePercent: round2((acc / grand) * 100) }; });
}
