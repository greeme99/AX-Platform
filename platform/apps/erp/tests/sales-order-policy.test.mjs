// ERP 수주 상태 전이 정책 검증 (ADR-015·016, Order-to-Cash). C1 진성 관통 체인의 상태 가드.
import assert from "node:assert/strict";
import test from "node:test";
import { assertConfirmable, assertCancellable } from "../dist/sales-orders/sales-order-policy.js";

test("DRAFT can be confirmed", () => {
  assert.doesNotThrow(() => assertConfirmable("DRAFT"));
});

test("non-DRAFT cannot be confirmed (409)", () => {
  for (const st of ["CONFIRMED", "CANCELLED"]) {
    assert.throws(() => assertConfirmable(st), (e) => e.getStatus() === 409);
  }
});

test("DRAFT can be cancelled directly", () => {
  assert.doesNotThrow(() => assertCancellable("DRAFT"));
});

test("confirmed order needs compensation, not direct cancel (409)", () => {
  assert.throws(() => assertCancellable("CONFIRMED"), (e) => e.getStatus() === 409);
});

test("error carries current status in detail", () => {
  assert.throws(
    () => assertConfirmable("CONFIRMED"),
    (e) => {
      const body = e.getResponse();
      return typeof body === "object" && String(body.detail).includes("CONFIRMED");
    },
  );
});
