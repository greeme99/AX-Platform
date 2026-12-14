// O1 하드닝(409/422) 순수 정책 단위 테스트.
// P12 신뢰성·P13 교육은 A-PC 구현으로 통합되어 tests/reliability.test.mjs·tests/training.test.mjs가 검증한다(PR #9 병합).
import assert from "node:assert/strict";
import test from "node:test";
import { assertCapaReady, assertTransition } from "../dist/quality/quality.policy.js";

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
