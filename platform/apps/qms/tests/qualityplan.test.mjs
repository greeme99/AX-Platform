// P8 AP 표 산정과 PFMEA 승인·관리계획 커버리지·FAI 제출/승인 규칙을 검증한다(DEC-QMS-WEB-034).
import assert from "node:assert/strict";
import test from "node:test";
import { UnprocessableEntityException } from "@nestjs/common";
import { actionPriority, assertAllMeasured, assertAllPass, assertControlPlanCovered, assertPfmeaApprovable, assertValueFits, judge, withAp } from "../dist/qualityplan/qualityplan.policy.js";

const is422 = (e) => e instanceof UnprocessableEntityException;
// 표의 각 줄: S 구간 대표값 → O 구간 대표값(8-10, 6-7, 4-5, 2-3, 1) → D 구간 대표값(7-10, 5-6, 2-4, 1)
const S = [[9, 10], [7, 8], [4, 5, 6], [2, 3], [1]];
const O = [[8, 9, 10], [6, 7], [4, 5], [2, 3], [1]];
const D = [[7, 8, 9, 10], [5, 6], [2, 3, 4], [1]];
const EXPECT = [
  ["HHHH", "HHHH", "HHHM", "HMLL", "LLLL"],
  ["HHHH", "HHHM", "HMMM", "MMLL", "LLLL"],
  ["HHMM", "MMML", "MLLL", "LLLL", "LLLL"],
  ["MMLL", "LLLL", "LLLL", "LLLL", "LLLL"],
  ["LLLL", "LLLL", "LLLL", "LLLL", "LLLL"],
];

test("actionPriority matches the AP table for every S/O/D combination", () => {
  for (let si = 0; si < 5; si++) for (let oi = 0; oi < 5; oi++) for (let di = 0; di < 4; di++)
    for (const s of S[si]) for (const o of O[oi]) for (const d of D[di]) assert.equal(actionPriority(s, o, d), EXPECT[si][oi][di], `S${s} O${o} D${d}`);
  // 대표 점검: 9·8·7 = H, 5·5·5 = M, 10·1·10 = L
  assert.equal(actionPriority(9, 8, 7), "H");
  assert.equal(actionPriority(8, 4, 5), "M");
  assert.equal(actionPriority(10, 1, 10), "L");
});

test("actionPriority rejects values outside 1..10", () => {
  for (const bad of [[0, 5, 5], [5, 11, 5], [5, 5, 1.5], [5, 5, NaN]]) assert.throws(() => actionPriority(...bad), RangeError);
});

const row = (rowId, s, o, d, recommendedAction) => ({ rowId, severity: s, occurrence: o, detection: d, recommendedAction });

test("withAp stores server-computed ap and rejects duplicate rowId", () => {
  const rows = withAp([{ ...row("R01", 9, 8, 7), ap: "L" }, row("R02", 2, 2, 2)]);
  assert.deepEqual(rows.map((r) => r.ap), ["H", "L"]);
  assert.throws(() => withAp([row("R01", 1, 1, 1), row("R01", 1, 1, 1)]), is422);
});

test("PFMEA approval needs recommendedAction on every AP=H row and lists them", () => {
  assertPfmeaApprovable([row("R01", 9, 8, 7, "금형 개선"), row("R02", 2, 2, 2)]);
  assert.throws(() => assertPfmeaApprovable([row("R01", 9, 8, 7), row("R02", 10, 9, 10, "  "), row("R03", 9, 8, 7, "ok")]), (e) => is422(e) && /R01, R02/.test(e.message) && !/R03/.test(e.message));
});

test("control plan approval lists characteristic codes missing from the specification", () => {
  assertControlPlanCovered(["A", "B"], new Set(["A", "B", "C"]));
  assert.throws(() => assertControlPlanCovered(["A", "X", "Y"], new Set(["A"])), (e) => is422(e) && /X, Y/.test(e.message));
});

const num = { code: "DIM", valueType: "NUMERIC", required: true, lowerSpecLimit: "9.5", upperSpecLimit: "10.5" };

test("FAI value must fit the characteristic type and is judged by the existing rule", () => {
  assertValueFits(num, { characteristicCode: "DIM", numericValue: "10" });
  assert.throws(() => assertValueFits(num, { characteristicCode: "DIM", textValue: "10" }), is422);
  assert.throws(() => assertValueFits(num, { characteristicCode: "DIM", numericValue: "10", booleanValue: true }), is422);
  assert.equal(judge(num, { characteristicCode: "DIM", numericValue: "10.4" }), "PASS");
  assert.equal(judge(num, { characteristicCode: "DIM", numericValue: "10.6" }), "FAIL");
  assert.equal(judge({ code: "OK", valueType: "BOOLEAN", required: true }, { characteristicCode: "OK", booleanValue: false }), "FAIL");
});

test("FAI submit needs all characteristics measured; approval needs all PASS", () => {
  assertAllMeasured(["A", "B"], new Set(["A", "B"]));
  assert.throws(() => assertAllMeasured(["A", "B"], new Set(["A"])), (e) => is422(e) && /B/.test(e.message));
  assertAllPass([{ characteristicCode: "A", result: "PASS" }]);
  assert.throws(() => assertAllPass([{ characteristicCode: "A", result: "PASS" }, { characteristicCode: "B", result: "FAIL" }]), (e) => is422(e) && /B/.test(e.message));
});
