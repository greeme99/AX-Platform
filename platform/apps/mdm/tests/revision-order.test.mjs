// MDM 개정코드 단조 비교 검증 (ADR-023 W-3). PLM→MDM 위임 재처리 안전의 핵심 가드.
import assert from "node:assert/strict";
import test from "node:test";
import { compareRevisionCode } from "../dist/delegation/revision-order.js";

test("no applied revision is always a new apply", () => {
  assert.equal(compareRevisionCode("A", null), 1);
});

test("alphabetic order A < B < C", () => {
  assert.ok(compareRevisionCode("C", "B") > 0);
  assert.ok(compareRevisionCode("B", "A") > 0);
  assert.ok(compareRevisionCode("A", "C") < 0); // 과거 요청 → NOOP_STALE
});

test("equal revision yields 0 (NOOP_SAME 후보)", () => {
  assert.equal(compareRevisionCode("C", "C"), 0);
  assert.equal(compareRevisionCode(" c ", "C"), 0); // trim + upper
});

test("numeric revisions compare by value, not lexically", () => {
  assert.ok(compareRevisionCode("10", "9") > 0); // 사전순이면 틀림
  assert.ok(compareRevisionCode("2", "10") < 0);
  assert.equal(compareRevisionCode("07", "7"), 0); // 수치 동일
});

test("stale re-processing is negative (C 반영 후 B 요청)", () => {
  assert.ok(compareRevisionCode("B", "C") < 0);
});
