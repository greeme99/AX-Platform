// SPC 관리도 상수·한계·Nelson 8규칙·공정능력·계수형 관리도와 P2 계약 반영을 표준 기준값으로 검증한다(DEC-QMS-WEB-017).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { UnprocessableEntityException } from "@nestjs/common";
import { assertSpcConfig, attributeChart, capability, CONTROL_CONSTANTS, effectiveSeries, evaluateMeasurement, imrLimits, lotSubgroups, MIN_POINTS, nelson, xbarRLimits } from "../dist/spc/spc.policy.js";

const near = (actual, expected, tolerance = 0.005) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≉ ${expected}`);
const is422 = (e) => e instanceof UnprocessableEntityException && e.getStatus() === 422;
const at = (values, rules) => nelson(values, 0, 1, rules);

test("control chart constants match the AIAG/ASTM E2587 table", () => {
  assert.deepEqual(CONTROL_CONSTANTS[5], { A2: 0.577, D3: 0, D4: 2.114, d2: 2.326 });
  assert.deepEqual(CONTROL_CONSTANTS[10], { A2: 0.308, D3: 0.223, D4: 1.777, d2: 3.078 });
  near(3 / CONTROL_CONSTANTS[2].d2, 2.66, 0.002); // E2 = 3/d2
  assert.equal(CONTROL_CONSTANTS[1], undefined);
  assert.equal(CONTROL_CONSTANTS[11], undefined);
});

test("I-MR limits use MR-bar/d2 (X-bar ± 2.66·MR-bar)", () => {
  const limits = imrLimits([10, 12, 11, 13, 12]);
  near(limits.x.center, 11.6);
  near(limits.spread.center, 1.5);
  near(limits.x.ucl, 11.6 + 2.66 * 1.5, 0.01);
  near(limits.x.lcl, 11.6 - 2.66 * 1.5, 0.01);
  near(limits.spread.ucl, 3.267 * 1.5);
  assert.equal(imrLimits([1]), null);
});

test("X-bar–R limits use A2·R-bar and D3/D4·R-bar", () => {
  const limits = xbarRLimits([[1, 2, 3, 4, 5], [2, 3, 4, 5, 6]]);
  near(limits.x.center, 3.5);
  near(limits.spread.center, 4);
  near(limits.x.ucl, 3.5 + 0.577 * 4);
  near(limits.spread.ucl, 2.114 * 4);
  assert.equal(limits.spread.lcl, 0);
  near(limits.sigmaWithin, 4 / 2.326);
});

test("Nelson rules 1-8 each fire on their textbook pattern", () => {
  assert.deepEqual(at([0, 0, 3.5])[2], [1]);
  const nine = Array(9).fill(0.5);
  assert.ok(at(nine)[8].includes(2));
  assert.ok(!at(nine)[7].includes(2));
  assert.ok(at([0, 0.1, 0.2, 0.3, 0.4, 0.5])[5].includes(3));
  assert.ok(!at([0, 0.1, 0.2, 0.2, 0.4, 0.5])[5].includes(3));
  const alternate = Array.from({ length: 14 }, (_, i) => (i % 2 ? -0.2 : 0.2));
  assert.ok(at(alternate)[13].includes(4));
  assert.ok(!at(alternate)[12].includes(4));
  assert.ok(at([2.5, 0, 2.5])[2].includes(5));
  assert.ok(!at([2.5, 0, -2.5])[2].includes(5));
  assert.ok(!at([2.5, 2.5, 0])[2].includes(5), "a normal point after two outliers is not re-flagged");
  assert.ok(!at([1.5, 1.5, 1.5, 1.5, 0])[4].includes(6));
  assert.ok(at([1.5, 1.5, 0, 1.5, 1.5])[4].includes(6));
  assert.ok(at(Array.from({ length: 15 }, (_, i) => (i % 3) * 0.3 - 0.3))[14].includes(7));
  assert.ok(at(Array.from({ length: 8 }, (_, i) => (i % 2 ? -1.5 : 1.5)))[7].includes(8));
  assert.ok(!at(Array(8).fill(1.5))[7].includes(8));
});

test("Nelson evaluation honours the configured rule subset and zero sigma", () => {
  assert.deepEqual(at(Array(9).fill(3.5), [2])[8], [2]);
  assert.deepEqual(at([0, 0, 3.5], [2, 3])[2], []);
  assert.deepEqual(nelson([5, 5, 5], 5, 0)[2], []);
});

test("capability uses within sigma for Cp/Cpk and overall s for Pp/Ppk", () => {
  const values = [9, 10, 11, 10, 10];
  const both = capability(values, 0.5, 7, 13);
  assert.equal(both.cp, 2);
  assert.equal(both.cpk, 2);
  near(both.pp, 6 / (6 * Math.SQRT1_2), 0.001);
  near(both.ppk, 3 / (3 * Math.SQRT1_2), 0.001);
  const upper = capability(values, 0.5, undefined, 13);
  assert.equal(upper.cp, null);
  assert.equal(upper.cpk, 2);
  assert.equal(capability(values, 0.5), null);
  assert.equal(capability([10, 10], 0, 7, 13).cp, null);
});

test("attribute charts p, np, c and u follow the standard limit formulas", () => {
  const p = attributeChart("P", [{ bucket: "a", n: 100, count: 5 }, { bucket: "b", n: 100, count: 15 }]);
  near(p.center, 0.1);
  near(p.points[0].ucl, 0.19);
  near(p.points[0].lcl, 0.01);
  assert.equal(p.points[1].outOfControl, false);
  const np = attributeChart("NP", [1, 2, 3].map((count, i) => ({ bucket: `${i}`, n: 50, count })));
  near(np.center, 2);
  near(np.points[0].ucl, 2 + 3 * Math.sqrt(50 * 0.04 * 0.96), 0.001);
  const c = attributeChart("C", [...Array(9).fill(2), 20].map((count, i) => ({ bucket: `${i}`, n: 1, count })));
  near(c.center, 3.8);
  assert.equal(c.points.at(-1).outOfControl, true);
  assert.equal(c.points[0].lcl, 0);
  const u = attributeChart("U", [{ bucket: "a", n: 10, count: 5 }, { bucket: "b", n: 20, count: 5 }]);
  near(u.center, 1 / 3, 0.0001);
  near(u.points[0].ucl, 1 / 3 + 3 * Math.sqrt(1 / 3 / 10), 0.001);
  assert.deepEqual(attributeChart("P", []).points, []);
});

test("SPC config is NUMERIC only, X-bar–R needs subgroup 2..10, rules 1..8 distinct", () => {
  assert.doesNotThrow(() => assertSpcConfig({ code: "T", valueType: "TEXT", spc: { enabled: false, chart: "IMR", action: "WARN" } }));
  assert.throws(() => assertSpcConfig({ code: "T", valueType: "TEXT", spc: { enabled: true, chart: "IMR", action: "WARN" } }), is422);
  assert.throws(() => assertSpcConfig({ code: "V", valueType: "NUMERIC", spc: { enabled: true, chart: "XBAR_R", action: "NCR" } }), is422);
  assert.throws(() => assertSpcConfig({ code: "V", valueType: "NUMERIC", spc: { enabled: true, chart: "IMR", action: "GATE", rules: [1, 1] } }), is422);
  assert.doesNotThrow(() => assertSpcConfig({ code: "V", valueType: "NUMERIC", spc: { enabled: true, chart: "XBAR_R", subgroupSize: 5, action: "GATE", rules: [1, 2] } }));
});

test("series drop corrected measurements and subgroups stay within one lot", () => {
  const t = (s) => new Date(`2026-11-05T00:00:${String(s).padStart(2, "0")}Z`);
  const rows = [{ id: "m2", correctsMeasurementId: "m1", measuredAt: t(1), createdAt: t(9) }, { id: "m1", correctsMeasurementId: null, measuredAt: t(1), createdAt: t(1) }, { id: "m0", correctsMeasurementId: null, measuredAt: t(0), createdAt: t(0) }];
  assert.deepEqual(effectiveSeries(rows).map((r) => r.id), ["m0", "m2"]);
  const item = (lot, s) => ({ measurementId: `${lot}${s}`, inspectionLotId: lot, value: s, measuredAt: t(s) });
  const groups = lotSubgroups([item("A", 1), item("B", 2), item("A", 3), item("B", 4), item("A", 5)], 2);
  assert.deepEqual(groups.map((g) => g.map((i) => i.measurementId)), [["A1", "A3"], ["B2", "B4"]]);
});

test("a new outlier raises a signal only after the minimum number of points", () => {
  const item = (i, value) => ({ measurementId: `m${i}`, inspectionLotId: "L", value, measuredAt: new Date(Date.UTC(2026, 10, 5, 0, i)) });
  // 패턴 없는 잡음(교대·연속 증가·한쪽 쏠림 없음). 완벽한 교대 값은 규칙 4·7이 정상적으로 잡는다.
  const noise = [0.3, -1.2, 0.8, 1.5, -0.4, -0.9, 0.1, 1.1, -1.6, 0.6, 0.2, -0.7, 1.3, -0.2, 0.5, -1.1, 0.9, -0.3, 1.4, -0.8];
  const stable = noise.map((z, i) => item(i, 10 + z * 0.1));
  const hit = evaluateMeasurement([...stable, item(20, 14)], { enabled: true, chart: "IMR", action: "NCR" }, "m20");
  assert.ok(hit.point.rules.includes(1));
  assert.equal(evaluateMeasurement(stable, { enabled: true, chart: "IMR", action: "NCR" }, "m19"), null);
  const few = Array.from({ length: MIN_POINTS - 2 }, (_, i) => item(i, 10));
  assert.equal(evaluateMeasurement([...few, item(99, 50)], { enabled: true, chart: "IMR", action: "NCR" }, "m99"), null);
});

test("P2 routes and contract operations are wired", async () => {
  const controller = await readFile(new URL("../src/spc/spc.controller.ts", import.meta.url), "utf8");
  assert.equal([...controller.matchAll(/@(Get|Post|Patch)\("/g)].length, 5);
  assert.match(controller, /RequireQmsRole\("qms:engineer"\) acknowledge\(/);
  const quality = await readFile(new URL("../src/quality/quality.service.ts", import.meta.url), "utf8");
  assert.match(quality, /assertNoGate\(actor\.companyCode, id\)/);
  assert.match(quality, /this\.spc\.evaluate\(tx, actor, row, measurement\)/);
  const api = await readFile(new URL("../../../../../AX-QMS/domains/core/contracts/openapi.yaml", import.meta.url), "utf8");
  for (const id of ["listSpcCharacteristics", "getSpcVariableChart", "getSpcAttributeChart", "listSpcSignals", "acknowledgeSpcSignal"]) assert.match(api, new RegExp(`operationId: ${id}\\b`), id);
});
