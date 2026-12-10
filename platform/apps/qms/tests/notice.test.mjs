// 협력사 공지 상태 계산(DEC-QMS-WEB-049-5).
import assert from "node:assert/strict";
import test from "node:test";
import { noticeState } from "../dist/supplier/supplier.policy.js";

test("notice state: withdrawn beats expiry, expiry beats active", () => {
  const now = new Date("2026-12-10T00:00:00Z");
  const past = new Date("2026-12-09T00:00:00Z"), future = new Date("2026-12-11T00:00:00Z");
  assert.equal(noticeState({ expiresAt: null, withdrawnAt: null }, now), "ACTIVE");
  assert.equal(noticeState({ expiresAt: future, withdrawnAt: null }, now), "ACTIVE");
  assert.equal(noticeState({ expiresAt: past, withdrawnAt: null }, now), "EXPIRED");
  assert.equal(noticeState({ expiresAt: now, withdrawnAt: null }, now), "EXPIRED");
  assert.equal(noticeState({ expiresAt: past, withdrawnAt: past }, now), "WITHDRAWN");
});
