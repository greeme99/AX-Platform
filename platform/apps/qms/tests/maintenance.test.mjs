// 설비 보전 설비 마스터 규칙을 검증한다(DEC-QMS-WEB-053).
import assert from "node:assert/strict";
import test from "node:test";
import { ConflictException, UnprocessableEntityException } from "@nestjs/common";
import { ASSET_NO, assertDoneOn, assertFirstDue, assertOccurredAt, breakdownNoFor, downtimeMinutes, assertInstalledOn, assertStatusChange, nextDueAfter, orderNoFor } from "../dist/maintenance/maintenance.policy.js";

const NOW = new Date("2026-12-15T00:00:00Z");

test("ASSET_NO accepts codes and rejects spaces or overlong values", () => {
  assert.ok(ASSET_NO.test("PRESS-01.A")); assert.ok(!ASSET_NO.test("bad no")); assert.ok(!ASSET_NO.test("-x")); assert.ok(!ASSET_NO.test("a".repeat(41)));
});
test("assertStatusChange allows run/stop/retire and needs a reason to stop or retire", () => {
  assertStatusChange("RUNNING", "STOPPED", "점검"); assertStatusChange("STOPPED", "RUNNING"); assertStatusChange("RUNNING", "RETIRED", "폐기"); assertStatusChange("STOPPED", "RETIRED", "폐기");
  assert.throws(() => assertStatusChange("RUNNING", "STOPPED"), UnprocessableEntityException);
  assert.throws(() => assertStatusChange("RUNNING", "RETIRED"), UnprocessableEntityException);
  assert.throws(() => assertStatusChange("RUNNING", "RUNNING"), ConflictException);
  assert.throws(() => assertStatusChange("RETIRED", "RUNNING"), ConflictException);
});
test("assertInstalledOn needs a real past date", () => {
  assert.equal(assertInstalledOn("2024-05-01", NOW).toISOString().slice(0, 10), "2024-05-01");
  assert.throws(() => assertInstalledOn("2026-02-30", NOW), UnprocessableEntityException);
  assert.throws(() => assertInstalledOn("2024-5-1", NOW), UnprocessableEntityException);
  assert.throws(() => assertInstalledOn("2027-01-01", NOW), UnprocessableEntityException);
});
test("assertFirstDue/assertDoneOn bound dates; nextDueAfter and orderNoFor compute", () => {
  assert.equal(assertFirstDue("2026-12-20", NOW).toISOString().slice(0, 10), "2026-12-20");
  assert.throws(() => assertFirstDue("2026-10-01", NOW), UnprocessableEntityException);
  assert.throws(() => assertFirstDue("2031-01-01", NOW), UnprocessableEntityException);
  assert.throws(() => assertFirstDue("2026-02-30", NOW), UnprocessableEntityException);
  assert.equal(assertDoneOn("2026-12-10", NOW).toISOString().slice(0, 10), "2026-12-10");
  assert.throws(() => assertDoneOn("2026-12-16", NOW), UnprocessableEntityException);
  assert.throws(() => assertDoneOn("2025-01-01", NOW), UnprocessableEntityException);
  assert.equal(nextDueAfter(new Date("2026-12-10"), 30).toISOString().slice(0, 10), "2027-01-09");
  assert.equal(orderNoFor("PRESS-01", 3), "PRESS-01-PM03");
});
test("assertOccurredAt bounds time; downtimeMinutes and breakdownNoFor compute", () => {
  assert.equal(assertOccurredAt("2026-12-14T10:00:00Z", NOW).toISOString(), "2026-12-14T10:00:00.000Z");
  assert.throws(() => assertOccurredAt("2026-12-16T00:00:00Z", NOW), UnprocessableEntityException);
  assert.throws(() => assertOccurredAt("2025-01-01T00:00:00Z", NOW), UnprocessableEntityException);
  assert.throws(() => assertOccurredAt("nope", NOW), UnprocessableEntityException);
  assert.equal(downtimeMinutes(new Date("2026-12-14T10:00:00Z"), new Date("2026-12-14T11:30:20Z")), 90);
  assert.equal(downtimeMinutes(new Date("2026-12-14T11:00:00Z"), new Date("2026-12-14T10:00:00Z")), 0);
  assert.equal(breakdownNoFor("PRESS-01", 2), "PRESS-01-BD02");
});
