// 계측기 사용 판정·유효 교정·MSA(Type 1, Gage R&R ANOVA)를 AIAG MSA 4판 예제 등 기준값으로 검증하고 P4 배선을 확인한다(DEC-QMS-WEB-017·019).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { UnprocessableEntityException } from "@nestjs/common";
import { calibrationDueAt, correctionKeepsOrder, effectiveCalibration, failureWindows, fUpperTail, gageRnR, maintenanceDueAt, type1Study, unusableReason } from "../dist/metrology/metrology.policy.js";

const is422 = (e) => e instanceof UnprocessableEntityException;
const near = (actual, expected, tol, label) => assert.ok(Math.abs(actual - expected) <= tol, `${label}: ${actual} vs ${expected}`);

// AIAG MSA 4판 Gage R&R 예제(부품 10 × 평가자 A·B·C × 3회).
const AIAG = {
  A: [[0.29, -0.56, 1.34, 0.47, -0.80, 0.02, 0.59, -0.31, 2.26, -1.36], [0.41, -0.68, 1.17, 0.50, -0.92, -0.11, 0.75, -0.20, 1.99, -1.25], [0.64, -0.58, 1.27, 0.64, -0.84, -0.21, 0.66, -0.17, 2.01, -1.31]],
  B: [[0.08, -0.47, 1.19, 0.01, -0.56, -0.20, 0.47, -0.63, 1.80, -1.68], [0.25, -1.22, 0.94, 1.03, -1.20, 0.22, 0.55, 0.08, 2.12, -1.62], [0.07, -0.68, 1.34, 0.20, -1.28, 0.06, 0.83, -0.34, 2.19, -1.50]],
  C: [[0.04, -1.38, 0.88, 0.14, -1.46, -0.29, 0.02, -0.46, 1.77, -1.49], [-0.11, -1.13, 1.09, 0.20, -1.07, -0.67, 0.01, -0.56, 1.45, -1.77], [-0.15, -0.96, 0.67, 0.11, -1.45, -0.49, 0.21, -0.49, 1.87, -2.16]],
};
const aiagObservations = Object.entries(AIAG).flatMap(([operator, trials]) => trials.flatMap((row) => row.map((value, j) => ({ part: `P${j + 1}`, operator, value }))));

test("AIAG Gage R&R ANOVA table and pooled components match the published example", () => {
  const r = gageRnR(aiagObservations);
  assert.deepEqual([r.parts, r.operators, r.trials], [10, 3, 3]);
  near(r.anova.part.ss, 88.3619, 1e-4, "SS part");
  near(r.anova.operator.ss, 3.1673, 1e-4, "SS appraiser");
  near(r.anova.interaction.ss, 0.3590, 1e-4, "SS interaction");
  near(r.anova.error.ss, 2.7589, 1e-4, "SS equipment");
  near(r.anova.total.ss, 94.6471, 1e-4, "SS total");
  near(r.anova.interaction.f, 0.434, 1e-3, "F interaction");
  assert.equal(r.anova.interactionPooled, true, "p > 0.25 pools interaction into error");
  near(r.components.repeatability.stdDev, 0.19993, 1e-4, "EV");
  near(r.components.reproducibility.stdDev, 0.22684, 1e-4, "AV");
  near(r.components.grr.stdDev, 0.30237, 1e-4, "GRR");
  near(r.components.part.stdDev, 1.04233, 1e-4, "PV");
  near(r.components.total.stdDev, 1.08530, 1e-4, "TV");
  near(r.components.grr.studyVarPct, 27.86, 0.01, "%GRR");
  assert.equal(r.ndc, 4);
  assert.equal(r.verdict, "CONDITIONAL");
  const tol = gageRnR(aiagObservations, 10);
  near(tol.components.grr.tolerancePct, 18.14, 0.01, "%Tolerance = 6·GRR/T");
  assert.equal(tol.verdict, "CONDITIONAL", "worse of %StudyVar and %Tolerance");
  assert.equal(gageRnR(aiagObservations, 100).verdict, "CONDITIONAL", "%Tol 1.8 but %SV 27.86 governs");
  const precise = gageRnR(aiagObservations.map((o) => ({ ...o, value: o.value * 1e-4 })));
  assert.ok(precise.components.repeatability.variance > 0, "tiny variances are not rounded to zero");
  near(precise.components.grr.studyVarPct, 27.86, 0.01, "%GRR is scale invariant");
});

test("F upper tail matches tabulated 5% critical values", () => {
  near(fUpperTail(4.10, 2, 10), 0.05, 1e-3, "F(2,10)");
  near(fUpperTail(4.96, 1, 10), 0.05, 1e-3, "F(1,10)");
  near(fUpperTail(2.71, 5, 20), 0.05, 1e-3, "F(5,20)");
  assert.equal(fUpperTail(0, 3, 9), 1);
});

test("significant interaction is kept as its own reproducibility component", () => {
  // 평가자 X는 부품 순서대로, Y는 반대로 치우친다(상호작용).
  const obs = [];
  const base = [1, 2, 3, 4, 5];
  base.forEach((b, i) => {
    for (const e of [0.01, -0.01]) {
      obs.push({ part: `P${i}`, operator: "X", value: b + 0.3 * i + e });
      obs.push({ part: `P${i}`, operator: "Y", value: b - 0.3 * i - e });
    }
  });
  const r = gageRnR(obs);
  assert.equal(r.anova.interactionPooled, false);
  assert.ok(r.components.interaction.variance > 0);
  near(r.components.reproducibility.variance, r.components.operator.variance + r.components.interaction.variance, 1e-6, "AV² = operator² + interaction²");
});

test("Gage R&R verdict branches: ACCEPTABLE and UNACCEPTABLE", () => {
  // 부품 10개 × 평가자 2 × 반복 2. noise가 작으면 적합, 부품 차이보다 크면 부적합.
  const design = (noise) => Array.from({ length: 10 }, (_, p) => ["A", "B"].flatMap((operator, o) => [0, 1].map((t) => ({ part: `P${p}`, operator, value: p + noise * (((p * 7 + o * 3 + t * 5) % 5) - 2) })))).flat();
  const good = gageRnR(design(0.01));
  assert.equal(good.verdict, "ACCEPTABLE");
  assert.ok(good.ndc >= 5);
  assert.equal(gageRnR(design(5)).verdict, "UNACCEPTABLE");
});

test("Gage R&R rejects unbalanced or too small designs", () => {
  assert.throws(() => gageRnR(aiagObservations.slice(1)), is422, "unbalanced");
  assert.throws(() => gageRnR(aiagObservations.filter((o) => o.operator === "A")), is422, "one operator");
  assert.throws(() => gageRnR(aiagObservations.filter((o) => o.part === "P1")), is422, "one part");
  assert.throws(() => gageRnR(aiagObservations, -1), is422, "negative tolerance");
});

test("Type 1 study: Cg = 0.2T/6s, Cgk = (0.1T − |bias|)/3s with hand-derived values", () => {
  const values = Array.from({ length: 26 }, (_, i) => (i % 2 ? 10.02 : 10.0));
  const r = type1Study({ reference: 10, tolerance: 1, values });
  near(r.mean, 10.01, 1e-9, "mean");
  near(r.stdDev, 0.0101980, 1e-6, "s");
  near(r.cg, 3.2686, 1e-4, "Cg");
  near(r.cgk, 2.9417, 1e-4, "Cgk");
  assert.equal(r.capable, true);
  const biased = type1Study({ reference: 9.97, tolerance: 1, values });
  near(biased.cgk, (0.1 - 0.04) / (3 * 0.010198039), 1e-4, "bias lowers Cgk");
  near(type1Study({ reference: 10.05, tolerance: 1, values }).cgk, (0.1 - 0.04) / (3 * 0.010198039), 1e-4, "negative bias uses |bias|");
  assert.throws(() => type1Study({ reference: 10, tolerance: 1, values: values.map((v) => v * 1e300) }), is422, "out of range values");
  assert.equal(type1Study({ reference: 10, tolerance: 0.2, values }).capable, false, "Cg 0.65 < 1.33");
  assert.equal(type1Study({ reference: 10, tolerance: 1, values, resolution: 0.1 }).resolutionOk, false, "resolution > 5% T");
  assert.throws(() => type1Study({ reference: 10, tolerance: 1, values: values.slice(0, 24) }), is422, "n < 25");
  assert.throws(() => type1Study({ reference: 10, tolerance: 1, values: Array(25).fill(10) }), is422, "s = 0");
});

test("effective calibration ignores corrected originals and takes the latest", () => {
  const d = (s) => new Date(`2026-${s}T00:00:00Z`);
  const recs = [
    { id: "a", calibratedAt: d("01-01"), createdAt: d("01-01"), result: "PASS", dueAt: d("07-01"), correctsRecordId: null },
    { id: "b", calibratedAt: d("06-01"), createdAt: d("06-01"), result: "FAIL", dueAt: null, correctsRecordId: null },
    { id: "c", calibratedAt: d("06-01"), createdAt: d("06-02"), result: "PASS", dueAt: d("12-01"), correctsRecordId: "b" },
  ];
  assert.equal(effectiveCalibration(recs).id, "c");
  assert.equal(effectiveCalibration(recs.slice(0, 2)).id, "b");
  assert.equal(effectiveCalibration([]), null);
});

test("equipment usability: status, never calibrated, failed, overdue", () => {
  const at = new Date("2026-11-05T00:00:00Z");
  const ok = { code: "G1", status: "ACTIVE", calibrationResult: "PASS", calibrationDueAt: new Date("2026-12-01T00:00:00Z") };
  assert.equal(unusableReason(ok, at), null);
  assert.match(unusableReason({ ...ok, status: "OUT_OF_SERVICE" }, at), /OUT_OF_SERVICE/);
  assert.match(unusableReason({ ...ok, calibrationResult: null }, at), /no calibration/);
  assert.match(unusableReason({ ...ok, calibrationResult: "FAIL" }, at), /failed/);
  assert.match(unusableReason({ ...ok, calibrationDueAt: new Date("2026-11-04T00:00:00Z") }, at), /overdue/);
  const cal = new Date("2026-11-01T00:00:00Z");
  assert.equal(calibrationDueAt("PASS", cal, 365, undefined).toISOString(), "2027-11-01T00:00:00.000Z");
  assert.equal(calibrationDueAt("FAIL", cal, 365, undefined), null);
  assert.throws(() => calibrationDueAt("ADJUSTED", cal, 365, new Date("2026-10-01T00:00:00Z")), is422);
  assert.equal(calibrationDueAt("PASS", cal, 365, new Date("2027-11-02T00:00:00Z")).toISOString(), "2027-11-02T00:00:00.000Z", "one day grace");
  assert.throws(() => calibrationDueAt("PASS", cal, 365, new Date("2027-11-03T00:00:00Z")), is422, "beyond interval");
  assert.throws(() => calibrationDueAt("FAIL", cal, 365, new Date("2026-12-01T00:00:00Z")), is422, "FAIL has no due date");
  assert.match(unusableReason({ ...ok, calibrationDueAt: at }, at) ?? "", /^$/, "due == at is still usable");
});

test("correction cannot jump over another record (hiding a later FAIL)", () => {
  const d = (s) => new Date(`2026-${s}T00:00:00Z`);
  const recs = [
    { id: "r1", calibratedAt: d("03-01"), createdAt: d("03-01"), result: "PASS", dueAt: d("12-01"), correctsRecordId: null },
    { id: "r2", calibratedAt: d("06-01"), createdAt: d("06-01"), result: "FAIL", dueAt: null, correctsRecordId: null },
  ];
  const now = d("07-15");
  assert.equal(correctionKeepsOrder(recs, "r1", d("07-01"), now), false, "PASS moved after the FAIL");
  assert.equal(correctionKeepsOrder(recs, "r1", d("06-01"), now), false, "same date as FAIL wins by createdAt");
  assert.equal(correctionKeepsOrder(recs, "r1", d("02-15"), now), true);
  assert.equal(correctionKeepsOrder(recs, "r2", d("07-01"), now), true, "latest record may move later");
  assert.equal(correctionKeepsOrder(recs, "missing", d("02-15"), now), false);
});

test("failure windows: since last valid pass, until next valid pass, survive recalibration", () => {
  const d = (s) => new Date(`2026-${s}T00:00:00Z`);
  const r = (id, s, result, correctsRecordId = null, created = s) => ({ id, calibratedAt: d(s), createdAt: d(created), result, dueAt: null, correctsRecordId });
  assert.deepEqual(failureWindows([r("f", "05-01", "FAIL")]), [{ recordId: "f", failedAt: d("05-01"), since: null, until: null }], "no prior pass");
  const history = [r("p1", "01-01", "PASS"), r("a1", "03-01", "ADJUSTED"), r("f1", "06-01", "FAIL"), r("p2", "06-10", "PASS"), r("f2", "09-01", "FAIL")];
  assert.deepEqual(failureWindows(history).map((w) => [w.recordId, w.since, w.until]), [["f2", d("06-10"), null], ["f1", d("03-01"), d("06-10")]], "ADJUSTED is a baseline; recalibration keeps the old window");
  const passCorrectedToFail = [...history, r("a1x", "03-01", "FAIL", "a1", "07-01")];
  assert.deepEqual(failureWindows(passCorrectedToFail).find((w) => w.recordId === "f1").since, d("01-01"), "corrected baseline falls back to earlier pass");
  const failCorrected = [...history, r("f1x", "06-01", "PASS", "f1", "06-02")];
  assert.deepEqual(failureWindows(failCorrected).map((w) => w.recordId), ["f2"], "corrected FAIL has no window");
  const sameDay = [r("p", "04-01", "PASS", null, "04-01"), r("f", "04-01", "FAIL", null, "04-02")];
  assert.equal(failureWindows(sameDay)[0].since.getTime(), d("04-01").getTime(), "same-day pass registered first is the baseline");
});

test("P4b: gauge-only calibration gate, maintenance and usage-limit gates by category", () => {
  const at = new Date("2026-06-01T00:00:00Z");
  const future = new Date("2026-12-01T00:00:00Z");
  const base = { code: "J-1", status: "ACTIVE", calibrationResult: null, calibrationDueAt: null };
  // 지그·치공구·생산설비는 교정 기록이 없어도 사용 가능(교정 게이트는 GAUGE만).
  assert.equal(unusableReason({ ...base, category: "JIG" }, at), null);
  assert.equal(unusableReason({ ...base, category: "PRODUCTION" }, at), null);
  assert.match(unusableReason({ ...base, category: "GAUGE" }, at), /no calibration/);
  // 보전 주기를 설정한 설비는 보전 기록이 있고 만료 전이어야 한다.
  const jig = { ...base, category: "JIG", maintenanceIntervalDays: 30 };
  assert.match(unusableReason(jig, at), /no maintenance record/);
  assert.match(unusableReason({ ...jig, maintenanceResult: "FAIL", maintenanceDueAt: null }, at), /failed its last maintenance/);
  assert.match(unusableReason({ ...jig, maintenanceResult: "PASS", maintenanceDueAt: new Date("2026-05-31T00:00:00Z") }, at), /maintenance is overdue/);
  assert.equal(unusableReason({ ...jig, maintenanceResult: "PASS", maintenanceDueAt: future }, at), null);
  // 사용 횟수 한도: count가 limit에 도달하면 차단, 한도 없으면 무제한(보전은 유효한 상태로 둔다).
  const serviceable = { ...jig, maintenanceResult: "PASS", maintenanceDueAt: future };
  assert.equal(unusableReason({ ...serviceable, usageLimit: 100, usageCount: 99 }, at), null);
  assert.match(unusableReason({ ...serviceable, usageLimit: 100, usageCount: 100 }, at), /usage limit/);
  assert.equal(unusableReason({ ...serviceable, usageLimit: null, usageCount: 10_000 }, at), null);
});

test("P4b: maintenance due date follows interval unless explicit, FAIL has none", () => {
  const d = new Date("2026-06-01T00:00:00Z");
  assert.equal(maintenanceDueAt("PASS", d, 30)?.toISOString(), "2026-07-01T00:00:00.000Z");
  assert.equal(maintenanceDueAt("PASS", d, 30, new Date("2026-06-15T00:00:00Z"))?.toISOString(), "2026-06-15T00:00:00.000Z");
  assert.equal(maintenanceDueAt("FAIL", d, 30), null);
  assert.throws(() => maintenanceDueAt("FAIL", d, 30, new Date("2026-06-15T00:00:00Z")), is422);
  assert.throws(() => maintenanceDueAt("PASS", d, 30, new Date("2026-05-01T00:00:00Z")), is422, "dueAt must be after maintainedAt");
  assert.equal(maintenanceDueAt("PASS", d, 30, new Date("2026-07-02T00:00:00Z"))?.toISOString(), "2026-07-02T00:00:00.000Z", "interval + 1 day allowed");
  assert.throws(() => maintenanceDueAt("PASS", d, 30, new Date("2026-07-02T00:00:01Z")), is422, "dueAt beyond interval + 1 day");
});

test("P4 routes, measurement gate and contract operations are wired", async () => {
  const controller = await readFile(new URL("../src/metrology/metrology.controller.ts", import.meta.url), "utf8");
  assert.equal([...controller.matchAll(/@(Get|Post|Patch)\("/g)].length, 9);
  assert.equal([...controller.matchAll(/RequireQmsRole\("qms:engineer"\)/g)].length, 5);
  const service = await readFile(new URL("../src/metrology/metrology.service.ts", import.meta.url), "utf8");
  const usable = service.match(/async assertUsable[\s\S]*?\r?\n  }\r?\n/)?.[0] ?? "";
  assert.ok(usable.length > 0, "assertUsable found");
  assert.match(usable, /FOR UPDATE`/, "assertUsable locks FOR UPDATE (share→update would deadlock)");
  assert.doesNotMatch(usable, /FOR SHARE/);
  assert.match(service, /usage_count = usage_count \+ 1 WHERE[^`]*usage_count < usage_limit/, "usage increment is one guarded UPDATE");
  const quality = await readFile(new URL("../src/quality/quality.service.ts", import.meta.url), "utf8");
  assert.match(quality, /this\.metrology\.assertUsable\(tx,/);
  assert.match(quality, /gaugeRequired && !equipmentId/);
  const api = await readFile(new URL("../../../../../AX-QMS/domains/core/contracts/openapi.yaml", import.meta.url), "utf8");
  for (const id of ["listEquipment", "createEquipment", "getEquipment", "updateEquipment", "recordCalibration", "recordMaintenance", "listMsaStudies", "createMsaStudy", "getMsaStudy"]) assert.match(api, new RegExp(`operationId: ${id}\\b`), id);
});
