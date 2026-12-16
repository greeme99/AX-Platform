// 통합 KPI 대시보드 기간 해석과 비율 계산을 검증한다(DEC-QMS-WEB-057-1).
import assert from "node:assert/strict";
import test from "node:test";
import { kpiRange, lotKpi, monthOf, KPI_MAX_DAYS } from "../dist/kpi/kpi.policy.js";

const NOW = new Date("2026-12-16T05:00:00.000Z");

test("kpiRange: 기본 30일(오늘 포함), to 포함·끝은 다음 날 0시", () => {
  const r = kpiRange(undefined, undefined, NOW);
  assert.deepEqual([r.fromText, r.toText], ["2026-11-17", "2026-12-16"]);
  assert.equal(r.end.toISOString(), "2026-12-17T00:00:00.000Z");
  const one = kpiRange("2026-12-01", "2026-12-01", NOW);
  assert.equal(one.end.getTime() - one.from.getTime(), 86_400_000);
});

test("kpiRange: 잘못된 날짜·역순·366일 초과는 422, 366일은 허용", () => {
  for (const [from, to] of [["2026-02-30", undefined], ["yesterday", undefined], [undefined, "2026/12/01"], ["2026-12-02", "2026-12-01"], ["2025-12-01", "2026-12-16"]]) {
    assert.throws(() => kpiRange(from, to, NOW), (e) => e.getStatus() === 422, `${from} ${to}`);
  }
  assert.equal(KPI_MAX_DAYS, 366);
  assert.doesNotThrow(() => kpiRange("2025-12-16", "2026-12-16", NOW)); // 366일
  assert.throws(() => kpiRange("2025-12-15", "2026-12-16", NOW)); // 367일
  assert.doesNotThrow(() => kpiRange("2024-02-29", "2024-03-01", NOW)); // 윤일
});

test("lotKpi: FPY=합격/완료, 조건부 합격은 합격이 아님, 0건은 null", () => {
  assert.deepEqual(lotKpi({ PASS: 0, FAIL: 0, CONDITIONAL_ACCEPT: 0, PENDING: 0 }), { completed: 0, pass: 0, fail: 0, conditional: 0, fpy: null, rejectRate: null });
  assert.deepEqual(lotKpi({ PASS: 2, FAIL: 1, CONDITIONAL_ACCEPT: 0, PENDING: 0 }), { completed: 3, pass: 2, fail: 1, conditional: 0, fpy: 0.667, rejectRate: 0.333 });
  const c = lotKpi({ PASS: 1, FAIL: 0, CONDITIONAL_ACCEPT: 1, PENDING: 0 });
  assert.equal(c.fpy, 0.5); assert.equal(c.conditional, 1);
});

test("monthOf: UTC 연-월", () => {
  assert.equal(monthOf(new Date("2026-12-31T23:59:59.999Z")), "2026-12");
  assert.equal(monthOf(new Date("2027-01-01T00:00:00.000Z")), "2027-01");
});
