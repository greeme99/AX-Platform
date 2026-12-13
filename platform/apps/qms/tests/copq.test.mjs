// 품질비용 순수 규칙(DEC-QMS-WEB-045): 비용 요소 분류·월 계산·금액 결정·역분개·구상 회수·집계.
import assert from "node:assert/strict";
import test from "node:test";
import { UnprocessableEntityException } from "@nestjs/common";
import { applyRecovery, assertNotFuture, assertReversible, CATEGORIES, currentPeriod, ELEMENTS, monthlySummary, pareto, periodEnd, periodRange, resolveAmount } from "../dist/copq/copq.policy.js";

const is422 = (e) => e instanceof UnprocessableEntityException;

test("every element maps to a PAF category; periods use Asia/Seoul", () => {
  for (const c of Object.values(ELEMENTS)) assert.ok(CATEGORIES.includes(c));
  assert.equal(currentPeriod(new Date("2026-11-30T15:30:00Z")), "2026-12");
  assert.equal(periodEnd("2026-02").toISOString().slice(0, 10), "2026-02-28");
  assert.deepEqual(periodRange("2026-11", "2027-01"), ["2026-11", "2026-12", "2027-01"]);
  assert.equal(periodRange(undefined, "2026-12").length, 12);
  assert.throws(() => periodRange("2027-01", "2026-12"), is422);
  assert.throws(() => periodRange("2024-01", "2026-12"), is422);
  assert.throws(() => assertNotFuture("2027-01", new Date("2026-12-08T00:00:00Z")), is422);
});

test("amount basis: MANUAL needs amount, STANDARD_RATE exactly one of quantity or hours", () => {
  assert.deepEqual(resolveAmount({ basis: "MANUAL", amount: 10 }), { amount: 10, rateKind: null });
  assert.throws(() => resolveAmount({ basis: "MANUAL" }), is422);
  assert.equal(resolveAmount({ basis: "STANDARD_RATE", quantity: 3, productId: "p" }).rateKind, "PRODUCT_UNIT");
  assert.equal(resolveAmount({ basis: "STANDARD_RATE", hours: 2 }).rateKind, "LABOR_HOUR");
  assert.throws(() => resolveAmount({ basis: "STANDARD_RATE", quantity: 3 }), is422);
  assert.throws(() => resolveAmount({ basis: "STANDARD_RATE", quantity: 3, hours: 1, productId: "p" }), is422);
  assert.throws(() => resolveAmount({ basis: "STANDARD_RATE", amount: 5, hours: 1 }), is422);
});

test("reversal and chargeback recovery rules", () => {
  assertReversible({ reversesId: null });
  assert.throws(() => assertReversible({ reversesId: "x" }), is422);
  assert.deepEqual(applyRecovery(100, 0, 40), { recovered: 40, settled: false });
  assert.deepEqual(applyRecovery(100, 40, 60), { recovered: 100, settled: true });
  assert.throws(() => applyRecovery(100, 40, 60.01), is422);
});

test("monthly summary ratio and failure Pareto", () => {
  const m = monthlySummary(["2026-11", "2026-12"], [
    { period: "2026-11", category: "APPRAISAL", amount: 100 }, { period: "2026-11", category: "INTERNAL_FAILURE", amount: 400 }, { period: "2026-12", category: "EXTERNAL_FAILURE", amount: 50 },
  ], [{ period: "2026-11", revenue: 10000, status: "CLOSED" }]);
  assert.deepEqual(m[0], { period: "2026-11", prevention: 0, appraisal: 100, internalFailure: 400, externalFailure: 0, total: 500, revenue: 10000, ratio: 5, closed: true });
  assert.equal(m[1].ratio, null);
  const p = pareto([{ key: "A", amount: 300 }, { key: "B", amount: 100 }, { key: "A", amount: -300 }, { key: "C", amount: 100 }, { key: null, amount: 999 }]);
  assert.deepEqual(p, [{ key: "B", amount: 100, cumulativePercent: 50 }, { key: "C", amount: 100, cumulativePercent: 100 }]);
});
