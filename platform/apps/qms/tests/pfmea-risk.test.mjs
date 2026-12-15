// PFMEA 위험 판정 규칙을 검증한다(DEC-QMS-WEB-054).
import assert from "node:assert/strict";
import test from "node:test";
import { riskReason, rpnOf, RPN_DEFAULT_THRESHOLD } from "../dist/pfmea-risk/pfmea-risk.policy.js";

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
