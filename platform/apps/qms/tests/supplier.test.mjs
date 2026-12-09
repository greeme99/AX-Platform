// 협력사 ASL 상태 정책(DEC-QMS-WEB-049).
import assert from "node:assert/strict";
import test from "node:test";
import { assertStatusChange, BLOCKING_STATUSES } from "../dist/supplier/supplier.policy.js";

test("status change: same status and return to CANDIDATE rejected", () => {
  assert.ok(assertStatusChange("APPROVED", "APPROVED"));
  assert.ok(assertStatusChange("APPROVED", "CANDIDATE"));
  assert.equal(assertStatusChange("CANDIDATE", "APPROVED"), null);
  assert.equal(assertStatusChange("HOLD", "CONDITIONAL"), null);
});
test("blocking statuses are HOLD and TERMINATED", () => {
  assert.deepEqual([...BLOCKING_STATUSES].sort(), ["HOLD", "TERMINATED"]);
});
