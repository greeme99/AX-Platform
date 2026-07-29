// QMS 핵심 판정과 직무분리 정책의 회귀를 방지한다.
import assert from "node:assert/strict";
import test from "node:test";
import { ForbiddenException } from "@nestjs/common";
import { assertCapaReady, assertDifferentActor, decideInspection } from "../dist/quality/quality.policy.js";

test("numeric inspection automatically fails outside limits", () => {
  assert.equal(decideInspection([{ code: "V", required: true, valueType: "NUMERIC", lowerSpecLimit: "4.5", upperSpecLimit: "5.5" }], [{ characteristicCode: "V", numericValue: "5.1" }]), "PASS");
  assert.equal(decideInspection([{ code: "V", required: true, valueType: "NUMERIC", upperSpecLimit: "5.5" }], [{ characteristicCode: "V", numericValue: "6" }]), "FAIL");
});
test("required measurement and CAPA prerequisites are enforced", () => {
  assert.throws(() => decideInspection([{ code: "A", required: true, valueType: "BOOLEAN" }], []), /missing/);
  assert.throws(() => assertCapaReady({ rootCause: "cause" }, 1), /required/);
  assert.throws(() => assertDifferentActor("u1", "u1", "approval"), (error) => error instanceof ForbiddenException && error.getStatus() === 403 && /forbidden/.test(error.message));
});
