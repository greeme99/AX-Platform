// P12 신뢰성 시험 판정 경계·주기·dueState·Pareto·입력 불변식을 검증한다(DEC-QMS-WEB-038).
import assert from "node:assert/strict";
import test from "node:test";
import { UnprocessableEntityException } from "@nestjs/common";
import { assertUniqueItems, dueState, judgeReliability, nextDueAt, pareto, totalFailures } from "../dist/reliability/reliability.policy.js";

const is422 = (e) => e instanceof UnprocessableEntityException;
const DAY = 86_400_000;

test("judge: failures equal to allowed pass, allowed+1 fails", () => {
  assert.equal(judgeReliability(0, 0), "PASS");
  assert.equal(judgeReliability(2, 2), "PASS");
  assert.equal(judgeReliability(3, 2), "FAIL");
  assert.equal(judgeReliability(1, 0), "FAIL");
});

test("totalFailures sums counts, rejects repeated codes and totals above sampleSize", () => {
  assert.equal(totalFailures([{ defectCode: "A", count: 2 }, { defectCode: "B", count: 1 }], 5), 3);
  assert.equal(totalFailures([], 1), 0);
  assert.throws(() => totalFailures([{ defectCode: "A", count: 1 }, { defectCode: "A", count: 1 }], 5), is422);
  assert.throws(() => totalFailures([{ defectCode: "A", count: 6 }], 5), is422);
  assert.equal(totalFailures([{ defectCode: "A", count: 5 }], 5), 5);
});

test("nextDueAt uses last test date, else approval date, plus interval", () => {
  const approved = new Date("2026-01-01T00:00:00Z"), last = new Date("2026-03-01T00:00:00Z");
  assert.equal(nextDueAt(null, approved, 30).toISOString(), "2026-01-31T00:00:00.000Z");
  assert.equal(nextDueAt(last, approved, 10).toISOString(), "2026-03-11T00:00:00.000Z");
});

test("dueState: OK beyond 7 days, DUE_SOON within 7 days (inclusive), OVERDUE once past", () => {
  const now = new Date("2026-06-01T00:00:00Z");
  assert.equal(dueState(new Date(now.getTime() + 7 * DAY + 1), now), "OK");
  assert.equal(dueState(new Date(now.getTime() + 7 * DAY), now), "DUE_SOON");
  assert.equal(dueState(new Date(now.getTime()), now), "DUE_SOON");
  assert.equal(dueState(new Date(now.getTime() - 1), now), "OVERDUE");
});

test("pareto sorts by count desc then code and merges across results", () => {
  const out = pareto([{ failures: [{ defectCode: "B", count: 1 }, { defectCode: "A", count: 1 }] }, { failures: [{ defectCode: "C", count: 5 }, { defectCode: "B", count: 1 }] }, { failures: [] }]);
  assert.deepEqual(out, [{ defectCode: "C", count: 5 }, { defectCode: "B", count: 2 }, { defectCode: "A", count: 1 }]);
});

test("assertUniqueItems rejects duplicate itemNo", () => {
  assert.doesNotThrow(() => assertUniqueItems([{ itemNo: "T01" }, { itemNo: "T02" }]));
  assert.throws(() => assertUniqueItems([{ itemNo: "T01" }, { itemNo: "T01" }]), is422);
});

test("assertFailedAtNotFuture allows past and 5 minutes of clock skew only", async () => {
  const { assertFailedAtNotFuture } = await import("../dist/reliability/reliability.policy.js");
  const now = new Date("2026-12-16T00:00:00Z");
  assertFailedAtNotFuture(new Date("2026-12-15T00:00:00Z"), now);
  assertFailedAtNotFuture(new Date(now.getTime() + 240_000), now);
  assert.throws(() => assertFailedAtNotFuture(new Date(now.getTime() + 301_000), now));
});

test("fieldStats gives MTBF, failure rate, FIT and MTTR; zero failures have null MTBF and MTTR", async () => {
  const { fieldStats } = await import("../dist/reliability/reliability.policy.js");
  const s = fieldStats([{ repairMinutes: 60, defectCode: "A" }, { repairMinutes: 120, defectCode: "A" }, { repairMinutes: null, defectCode: null }, { repairMinutes: 30, defectCode: "B" }], 10000);
  assert.equal(s.failureCount, 4); assert.equal(s.mtbfHours, 2500); assert.equal(s.failureRatePerHour, 0.0004); assert.equal(s.fit, 400000);
  assert.equal(s.repairSamples, 3); assert.equal(s.mttrHours, 1.17);
  assert.deepEqual(s.byDefectCode, [{ defectCode: "A", count: 2 }, { defectCode: "B", count: 1 }, { defectCode: null, count: 1 }]);
  const z = fieldStats([], 500);
  assert.equal(z.mtbfHours, null); assert.equal(z.mttrHours, null); assert.equal(z.fit, 0); assert.equal(z.failureCount, 0);
});
