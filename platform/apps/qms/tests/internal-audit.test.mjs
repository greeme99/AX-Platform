// 내부감사 계획·독립성 규칙을 검증한다(DEC-QMS-WEB-052).
import assert from "node:assert/strict";
import test from "node:test";
import { UnprocessableEntityException } from "@nestjs/common";
import { assertAuditors, assertPlannedDate, AUDIT_NO, normDept } from "../dist/internal-audit/internal-audit.policy.js";

const NOW = new Date("2026-12-15T00:00:00Z");
const a = (actorId, department) => ({ actorId, department });

test("AUDIT_NO accepts codes and rejects spaces or overlong values", () => {
  assert.ok(AUDIT_NO.test("IA-2026-01")); assert.ok(AUDIT_NO.test("A"));
  assert.ok(!AUDIT_NO.test("bad no")); assert.ok(!AUDIT_NO.test("-x")); assert.ok(!AUDIT_NO.test("a".repeat(41)));
});
test("normDept ignores case and surrounding spaces", () => { assert.equal(normDept("  qa "), "QA"); });
test("assertPlannedDate needs a real date within the allowed window", () => {
  assert.equal(assertPlannedDate("2027-01-10", NOW).toISOString().slice(0, 10), "2027-01-10");
  assert.throws(() => assertPlannedDate("2027-02-30", NOW), UnprocessableEntityException);
  assert.throws(() => assertPlannedDate("2027-1-10", NOW), UnprocessableEntityException);
  assert.throws(() => assertPlannedDate("2024-01-01", NOW), UnprocessableEntityException);
  assert.throws(() => assertPlannedDate("2031-01-01", NOW), UnprocessableEntityException);
});
test("assertAuditors: size, uniqueness, lead membership, own-department ban", () => {
  assertAuditors("MFG", "u1", [a("u1", "QA"), a("u2", "품질")]);
  assert.throws(() => assertAuditors("MFG", "u1", []), UnprocessableEntityException);
  assert.throws(() => assertAuditors("MFG", "u1", Array.from({ length: 11 }, (_, i) => a(i === 0 ? "u1" : `x${i}`, "QA"))), UnprocessableEntityException);
  assert.throws(() => assertAuditors("MFG", "u1", [a("u1", "QA"), a("u1", "QA")]), UnprocessableEntityException);
  assert.throws(() => assertAuditors("MFG", "zz", [a("u1", "QA")]), UnprocessableEntityException);
  assert.throws(() => assertAuditors("MFG", "u1", [a("u1", " mfg ")]), UnprocessableEntityException);
  assert.throws(() => assertAuditors("mfg", "u1", [a("u1", "QA"), a("u2", "MFG")]), /u2/);
});
