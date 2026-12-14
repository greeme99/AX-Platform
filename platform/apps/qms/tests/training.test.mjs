// P13 교육체계 유효 이수 판정·만료일·직무분리·재교육 대상·검사 차단 규칙을 검증한다(DEC-QMS-WEB-039).
import assert from "node:assert/strict";
import test from "node:test";
import { ConflictException, ForbiddenException, UnprocessableEntityException } from "@nestjs/common";
import { assertAttendanceOpen, assertEnrollable, assertSessionStart, assertInspectionAllowed, assertNotSelfRecord, blockingCourseNos, expiryOf, needsRetraining, trainingState } from "../dist/training/training.policy.js";

const DAY = 86_400_000;
const NOW = new Date("2026-12-07T00:00:00Z");
const after = (days) => new Date(NOW.getTime() + days * DAY);

test("expiryOf adds months from completion, clamps month end, null without validity", () => {
  assert.equal(expiryOf(new Date("2026-01-15T09:00:00Z"), 12).toISOString(), "2027-01-15T09:00:00.000Z");
  assert.equal(expiryOf(new Date("2026-01-31T00:00:00Z"), 1).toISOString(), "2026-02-28T00:00:00.000Z");
  assert.equal(expiryOf(new Date("2024-01-31T00:00:00Z"), 1).toISOString(), "2024-02-29T00:00:00.000Z");
  assert.equal(expiryOf(new Date("2026-11-30T00:00:00Z"), 3).toISOString(), "2027-02-28T00:00:00.000Z");
  assert.equal(expiryOf(new Date("2026-01-01T00:00:00Z"), null), null);
  assert.equal(expiryOf(new Date("2026-01-01T00:00:00Z"), undefined), null);
});

test("trainingState: MISSING, QUALIFIED, EXPIRING boundary at 30 days, EXPIRED, RETRAINING wins", () => {
  assert.equal(trainingState(null, false, NOW), "MISSING");
  assert.equal(trainingState({ expiresAt: null }, false, NOW), "QUALIFIED");
  assert.equal(trainingState({ expiresAt: after(31) }, false, NOW), "QUALIFIED");
  assert.equal(trainingState({ expiresAt: after(30) }, false, NOW), "EXPIRING");
  assert.equal(trainingState({ expiresAt: after(1) }, false, NOW), "EXPIRING");
  assert.equal(trainingState({ expiresAt: NOW }, false, NOW), "EXPIRING");
  assert.equal(trainingState({ expiresAt: new Date(NOW.getTime() - 1) }, false, NOW), "EXPIRED");
  assert.equal(trainingState({ expiresAt: after(90) }, true, NOW), "RETRAINING");
  assert.equal(trainingState(null, true, NOW), "RETRAINING");
});

test("assertNotSelfRecord forbids recording one's own training", () => {
  assert.throws(() => assertNotSelfRecord("u1", "u1"), (e) => e instanceof ForbiddenException);
  assert.doesNotThrow(() => assertNotSelfRecord("u1", "u2"));
});

test("needsRetraining: different or missing revision needs it, same revision does not", () => {
  assert.equal(needsRetraining("A", "B"), true);
  assert.equal(needsRetraining(null, "B"), true);
  assert.equal(needsRetraining("B", "B"), false);
});

const course = (id, extra = {}) => ({ id, courseNo: `C-${id}`, active: true, blockInspection: true, targetRoles: ["qms:inspector"], ...extra });
const states = (o) => new Map(Object.entries(o));

test("blockingCourseNos: only active blocking inspector courses with non-valid state", () => {
  const courses = [course("2"), course("1"), course("3", { blockInspection: false }), course("4", { active: false }), course("5", { targetRoles: ["qms:engineer"] }), course("6")];
  const st = states({ 1: "MISSING", 2: "EXPIRED", 3: "MISSING", 4: "MISSING", 5: "MISSING", 6: "QUALIFIED" });
  assert.deepEqual(blockingCourseNos(["qms:inspector"], courses, st), ["C-1", "C-2"]);
  assert.deepEqual(blockingCourseNos(["qms:inspector"], [course("7")], states({ 7: "RETRAINING" })), ["C-7"]);
  assert.deepEqual(blockingCourseNos(["qms:inspector"], [course("8")], states({ 8: "EXPIRING" })), []);
  assert.deepEqual(blockingCourseNos(["qms:inspector"], [course("9")], states({})), ["C-9"], "unknown state counts as missing");
});

test("assertInspectionAllowed: 403 naming course numbers; non-inspector and no courses pass", () => {
  assert.throws(() => assertInspectionAllowed(["qms:inspector"], [course("1")], states({ 1: "MISSING" })), (e) => e.problem?.status === 403 && /C-1/.test(e.problem.detail));
  assert.doesNotThrow(() => assertInspectionAllowed(["qms:engineer"], [course("1")], states({ 1: "MISSING" })));
  assert.doesNotThrow(() => assertInspectionAllowed(["qms:inspector"], [], states({})));
  assert.doesNotThrow(() => assertInspectionAllowed(["qms:inspector"], [course("1")], states({ 1: "QUALIFIED" })));
});

// DEC-QMS-WEB-051-1 교육 회차 규칙
test("assertSessionStart allows past 30 days to future 400 days only", () => {
  assertSessionStart(after(-30), NOW); assertSessionStart(after(400), NOW); assertSessionStart(NOW, NOW);
  assert.throws(() => assertSessionStart(after(-31), NOW), UnprocessableEntityException);
  assert.throws(() => assertSessionStart(after(401), NOW), UnprocessableEntityException);
  assert.throws(() => assertSessionStart(new Date("x"), NOW), UnprocessableEntityException);
});
test("assertEnrollable needs a planned session with enough seats", () => {
  assertEnrollable("PLANNED", 5, 3, 2); assertEnrollable("PLANNED", 5, 5, 0);
  assert.throws(() => assertEnrollable("PLANNED", 5, 3, 3), ConflictException);
  assert.throws(() => assertEnrollable("CANCELLED", 5, 0, 1), ConflictException);
});
test("assertAttendanceOpen needs a planned session that has started", () => {
  assertAttendanceOpen("PLANNED", after(-1), NOW); assertAttendanceOpen("PLANNED", NOW, NOW);
  assert.throws(() => assertAttendanceOpen("PLANNED", after(1), NOW), ConflictException);
  assert.throws(() => assertAttendanceOpen("CANCELLED", after(-1), NOW), ConflictException);
});
