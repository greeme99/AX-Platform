// 설비 보전 설비 마스터 규칙을 검증한다(DEC-QMS-WEB-053).
import assert from "node:assert/strict";
import test from "node:test";
import { ConflictException, UnprocessableEntityException } from "@nestjs/common";
import { ASSET_NO, assertInstalledOn, assertStatusChange } from "../dist/maintenance/maintenance.policy.js";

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
