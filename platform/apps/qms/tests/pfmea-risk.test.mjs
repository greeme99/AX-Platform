// PFMEA 위험 판정 규칙을 검증한다(DEC-QMS-WEB-054).
import assert from "node:assert/strict";
import test from "node:test";
import { UnprocessableEntityException } from "@nestjs/common";
import { assertActionDue, linkKeyOf, reviewSuggested, riskReason, rpnOf, RPN_DEFAULT_THRESHOLD } from "../dist/pfmea-risk/pfmea-risk.policy.js";

test("rpnOf multiplies severity, occurrence and detection", () => {
  assert.equal(rpnOf(9, 8, 7), 504); assert.equal(rpnOf(1, 1, 1), 1); assert.equal(rpnOf(10, 10, 10), 1000);
});
test("riskReason puts severity first, then the RPN threshold", () => {
  assert.equal(riskReason(9, 9, RPN_DEFAULT_THRESHOLD), "SEVERITY");
  assert.equal(riskReason(10, 10, 1000), "SEVERITY");
  assert.equal(riskReason(8, 200, RPN_DEFAULT_THRESHOLD), "RPN");
  assert.equal(riskReason(5, 100, RPN_DEFAULT_THRESHOLD), "RPN");
  assert.equal(riskReason(5, 99, RPN_DEFAULT_THRESHOLD), null);
  assert.equal(riskReason(5, 99, 50), "RPN");
});
test("assertActionDue accepts today and near future, rejects past, invalid and far dates", () => {
  const now = new Date("2026-12-15T10:00:00Z");
  assert.equal(assertActionDue("2026-12-15", now).toISOString().slice(0, 10), "2026-12-15");
  assert.equal(assertActionDue("2027-03-01", now).toISOString().slice(0, 10), "2027-03-01");
  assert.throws(() => assertActionDue("2026-12-14", now), UnprocessableEntityException);
  assert.throws(() => assertActionDue("2026-02-30", now), UnprocessableEntityException);
  assert.throws(() => assertActionDue("2031-01-01", now), UnprocessableEntityException);
});
test("linkKeyOf is stable per row/code/ncr and reviewSuggested applies the minimum", () => {
  assert.equal(linkKeyOf("R01", "SOLDER-BRIDGE", undefined), "R01|SOLDER-BRIDGE|");
  assert.equal(linkKeyOf("R01", undefined, "abc"), "R01||abc");
  assert.notEqual(linkKeyOf("R01", "A", undefined), linkKeyOf("R02", "A", undefined));
  assert.equal(reviewSuggested(3, 3), true); assert.equal(reviewSuggested(2, 3), false); assert.equal(reviewSuggested(0, 1), false);
});
