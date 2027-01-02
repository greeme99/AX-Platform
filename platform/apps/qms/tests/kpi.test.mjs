// 통합 KPI 대시보드 기간 해석과 비율 계산을 검증한다(DEC-QMS-WEB-057-1).
import assert from "node:assert/strict";
import test from "node:test";
import { csvCell, dashboardCsv, diff, flatten, inRange, kpiRange, lotKpi, monthOf, reportRange, scheduleDue, toCsv, trendBuckets, trendCsv, KPI_MAX_DAYS } from "../dist/kpi/kpi.policy.js";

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

test("trendBuckets: 주는 월요일 시작·경계로 자름, 월은 달 경계, 빈틈·겹침 없음", () => {
  const d = (s) => new Date(`${s}T00:00:00.000Z`);
  // 2026-12-16은 수요일. 12-14(월)~12-20(일)이 한 주.
  const week = trendBuckets(d("2026-12-01"), d("2026-12-17"), "WEEK");
  assert.deepEqual(week.map((b) => b.label), ["2026-12-01", "2026-12-07", "2026-12-14"]);
  assert.equal(week[0].end.toISOString().slice(0, 10), "2026-12-07"); // 12-01(화)~12-06(일)
  assert.equal(week[2].end.toISOString().slice(0, 10), "2026-12-17"); // 끝은 기간 경계로 자름
  const month = trendBuckets(d("2026-11-17"), d("2026-12-17"), "MONTH");
  assert.deepEqual(month.map((b) => b.label), ["2026-11", "2026-12"]);
  for (const list of [week, month]) for (let i = 1; i < list.length; i++) assert.equal(list[i].start.getTime(), list[i - 1].end.getTime(), "contiguous");
  assert.equal(trendBuckets(d("2026-12-16"), d("2026-12-17"), "WEEK").length, 1);
  assert.equal(trendBuckets(d("2025-12-16"), d("2026-12-17"), "WEEK").length >= 53, true);
  assert.equal(trendBuckets(d("2025-12-16"), d("2026-12-17"), "MONTH").length, 13);
});

test("diff·inRange: null 전파, 소수 3자리, 끝은 제외", () => {
  assert.equal(diff(0.667, 0.5), 0.167); assert.equal(diff(null, 0.5), null); assert.equal(diff(0.5, null), null);
  const a = new Date("2026-12-01T00:00:00Z"); const b = new Date("2026-12-02T00:00:00Z");
  assert.equal(inRange(a, a, b), true); assert.equal(inRange(b, a, b), false);
});

test("csvCell: 수식 주입 방지·따옴표·null·음수", () => {
  assert.equal(csvCell("=1+1"), "'=1+1"); assert.equal(csvCell("@SUM(A1)"), "'@SUM(A1)"); assert.equal(csvCell("-cmd"), "'-cmd"); assert.equal(csvCell("\tx"), "'\tx");
  assert.equal(csvCell(-3), "-3"); assert.equal(csvCell(null), ""); assert.equal(csvCell(undefined), ""); assert.equal(csvCell(0.5), "0.5");
  assert.equal(csvCell('a,"b"'), '"a,""b"""'); assert.equal(csvCell("a\nb"), '"a\nb"');
});

test("toCsv·flatten·dashboardCsv: BOM·CRLF·중첩 키", () => {
  assert.equal(toCsv([["a", "b"], [1, null]]), "\uFEFFa,b\r\n1,\r\n");
  assert.deepEqual(flatten({ x: { y: 1, z: null }, w: 2 }), [["x.y", 1], ["x.z", null], ["w", 2]]);
  assert.equal(dashboardCsv({ inspection: { fpy: 0.5 } }), "\uFEFFmetric,value\r\ninspection.fpy,0.5\r\n");
});

test("trendCsv: 구간 행 + CURRENT·PREVIOUS, 열은 키 합집합", () => {
  const csv = trendCsv({ buckets: [{ label: "2026-12-01", n: 1 }], current: { n: 2 }, previous: { n: 3, extra: 9 } });
  const lines = csv.replace("\uFEFF", "").trim().split("\r\n");
  assert.equal(lines[0], "label,n,extra"); assert.equal(lines[1], "2026-12-01,1,"); assert.equal(lines[2], "CURRENT,2,"); assert.equal(lines[3], "PREVIOUS,3,9");
});

test("reportRange: 어제까지 최근 N일(UTC)", () => {
  const now = new Date("2026-12-16T05:00:00.000Z");
  assert.deepEqual(reportRange(1, now), { from: "2026-12-15", to: "2026-12-15" });
  assert.deepEqual(reportRange(7, now), { from: "2026-12-09", to: "2026-12-15" });
  assert.deepEqual(reportRange(30, new Date("2027-01-03T00:00:00.000Z")), { from: "2026-12-04", to: "2027-01-02" });
});

test("scheduleDue: DAILY 매일, WEEKLY 월요일만, NONE 없음", () => {
  const mon = new Date(2026, 11, 14); const tue = new Date(2026, 11, 15); // 로컬 날짜: 2026-12-14는 월요일
  assert.equal(scheduleDue("DAILY", tue), true); assert.equal(scheduleDue("WEEKLY", mon), true);
  assert.equal(scheduleDue("WEEKLY", tue), false); assert.equal(scheduleDue("NONE", mon), false);
});
