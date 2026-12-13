// O1 하드닝(409/422), P12 신뢰성 보증, P13 교육체계 순수 정책 단위 테스트.
import assert from "node:assert/strict";
import test from "node:test";
import { assertCapaReady, assertTransition } from "../dist/quality/quality.policy.js";
import { buildFailureModePareto, computeNextDueAt, evaluateReliabilityRun } from "../dist/reliability/reliability.policy.js";
import { assertQualified, computeRecordStatus, evaluateQualification } from "../dist/training/training.policy.js";

test("O1: assertTransition throws ConflictException (409) instead of generic Error", () => {
  assert.throws(
    () => assertTransition("DRAFT", "IN_REVIEW"),
    (err) => err?.getStatus?.() === 409 && /Expected IN_REVIEW but found DRAFT/.test(err.message),
  );
});

test("O1: assertCapaReady throws UnprocessableEntityException (422)", () => {
  assert.throws(
    () => assertCapaReady({ rootCause: null, effectivenessCriteria: "ok" }, 0),
    (err) => err?.getStatus?.() === 422,
  );
});

test("P12: evaluateReliabilityRun decides PASS/FAIL and enforces sample size & failureMode", () => {
  assert.equal(evaluateReliabilityRun(10, 10, 0), "PASS");
  assert.equal(evaluateReliabilityRun(10, 12, 2, "SOLDER_CRACK"), "FAIL");
  assert.throws(() => evaluateReliabilityRun(10, 8, 0), (err) => err?.getStatus?.() === 422);
  assert.throws(() => evaluateReliabilityRun(10, 10, 1, ""), (err) => err?.getStatus?.() === 422);
});

test("P12: computeNextDueAt and buildFailureModePareto compute schedule and cumulative %", () => {
  const base = new Date("2026-12-01T00:00:00.000Z");
  assert.equal(computeNextDueAt(base, 30).toISOString(), "2026-12-31T00:00:00.000Z");
  const pareto = buildFailureModePareto([
    { failedCount: 3, failureMode: "THERMAL_DRIFT" },
    { failedCount: 7, failureMode: "SOLDER_CRACK" },
    { failedCount: 0, failureMode: null },
  ]);
  assert.equal(pareto.length, 2);
  assert.equal(pareto[0].failureMode, "SOLDER_CRACK");
  assert.equal(pareto[0].sharePct, 70);
  assert.equal(pareto[1].cumulativePct, 100);
});

test("P13: computeRecordStatus and evaluateQualification detect valid, expired, missing, retraining", () => {
  const now = new Date("2026-12-06T00:00:00.000Z");
  assert.equal(computeRecordStatus({ status: "VALID", expiresAt: new Date("2027-01-01T00:00:00.000Z") }, now), "VALID");
  assert.equal(computeRecordStatus({ status: "VALID", expiresAt: new Date("2026-12-01T00:00:00.000Z") }, now), "EXPIRED");
  assert.equal(computeRecordStatus({ status: "RETRAINING_REQUIRED", expiresAt: new Date("2027-01-01T00:00:00.000Z") }, now), "RETRAINING_REQUIRED");

  const courses = [
    { id: "c1", courseCode: "TRN-SPC-01", targetRole: "qms:inspector", workCenter: "SMT-1", mandatory: true, status: "ACTIVE" },
    { id: "c2", courseCode: "TRN-ESD-01", targetRole: "qms:inspector", workCenter: null, mandatory: true, status: "ACTIVE" },
  ];
  const bad = evaluateQualification(
    courses,
    [{ courseId: "c1", status: "RETRAINING_REQUIRED", expiresAt: new Date("2027-01-01T00:00:00.000Z") }],
    ["qms:inspector"],
    "SMT-1",
    now,
  );
  assert.equal(bad.qualified, false);
  assert.deepEqual(bad.retrainingCourseCodes, ["TRN-SPC-01"]);
  assert.deepEqual(bad.missingCourseCodes, ["TRN-ESD-01"]);
  assert.throws(() => assertQualified(bad), (err) => err?.getStatus?.() === 422);

  const ok = evaluateQualification(
    courses,
    [
      { courseId: "c1", status: "VALID", expiresAt: new Date("2027-01-01T00:00:00.000Z") },
      { courseId: "c2", status: "VALID", expiresAt: new Date("2027-01-01T00:00:00.000Z") },
    ],
    ["qms:inspector"],
    "SMT-1",
    now,
  );
  assert.equal(ok.qualified, true);
  assert.doesNotThrow(() => assertQualified(ok));
});
