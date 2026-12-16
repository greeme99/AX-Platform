// MES·ERP 수신 정규화·멱등 해시 규칙을 검증한다(DEC-QMS-WEB-058-1).
import assert from "node:assert/strict";
import test from "node:test";
import { normalizeInbound, payloadHash, stable } from "../dist/integration/integration.policy.js";

const P = "0190f5f8-7c20-7000-8000-00000000a001";
const lot = (payload) => normalizeInbound("MES", "LOT_RECEIVED", "EXT-1", payload);

test("LOT_RECEIVED: 기본 INCOMING·수량 문자열화·출처 참조 자동 구성", () => {
  const n = lot({ productId: P, lotNo: "L1", quantity: 500, supplierCode: "SUP-1" });
  assert.equal(n.kind, "LOT");
  assert.deepEqual(n.dto, { inspectionType: "INCOMING", productId: P, lotNo: "L1", quantity: "500", supplierCode: "SUP-1", workCenter: undefined, supplierStatusAcknowledged: false, sourceReference: { sourceSystem: "MES", referenceType: "LOT_RECEIVED", referenceId: "EXT-1" } });
  assert.equal(lot({ productId: P, lotNo: "L1", quantity: "7", inspectionType: "FINAL" }).dto.inspectionType, "FINAL");
});

test("LOT_RECEIVED: 잘못된 내용은 422", () => {
  for (const bad of [{}, { productId: "x", lotNo: "L", quantity: 1 }, { productId: P, quantity: 1 }, { productId: P, lotNo: "L", quantity: 0 }, { productId: P, lotNo: "L", quantity: "1.5" }, { productId: P, lotNo: "L", quantity: 1, inspectionType: "CUSTOMER_RETURN" }, { productId: P, lotNo: "L", quantity: 1, workCenter: "bad center" }, { productId: P, lotNo: "x".repeat(65), quantity: 1 }])
    assert.throws(() => lot(bad), (e) => e.getStatus() === 422, JSON.stringify(bad));
});

test("DEFECT_REPORTED: PROCESS 부적합으로 정규화, 참조 기본값은 externalId", () => {
  const n = normalizeInbound("ERP", "DEFECT_REPORTED", "EXT-2", { severity: "MINOR", description: "흠집", defectCodes: ["A-1"] });
  assert.equal(n.kind, "NCR");
  assert.deepEqual(n.dto.affectedReference, { sourceSystem: "ERP", referenceType: "DEFECT_REPORTED", referenceId: "EXT-2" });
  assert.equal(n.dto.sourceType, "PROCESS");
  for (const bad of [{ severity: "HUGE", description: "x" }, { severity: "MINOR" }, { severity: "MINOR", description: "x", defectCodes: ["a b"] }, { severity: "MINOR", description: "x", defectCodes: Array(11).fill("A") }, { severity: "MINOR", description: "x", inspectionLotId: "nope" }])
    assert.throws(() => normalizeInbound("MES", "DEFECT_REPORTED", "E", bad), (e) => e.getStatus() === 422, JSON.stringify(bad));
  assert.throws(() => normalizeInbound("MES", "OTHER", "E", {}), (e) => e.getStatus() === 422);
});

test("stable·payloadHash: 키 순서와 시각 표기가 달라도 같은 내용이면 같은 해시", () => {
  assert.equal(stable({ b: 1, a: { d: [1, { y: 1, x: 2 }], c: null } }), stable({ a: { c: null, d: [1, { x: 2, y: 1 }] }, b: 1 }));
  const a = payloadHash("LOT_RECEIVED", "2026-12-16T01:00:00.000Z", { x: 1, y: 2 });
  assert.equal(a, payloadHash("LOT_RECEIVED", "2026-12-16T10:00:00+09:00", { y: 2, x: 1 }));
  assert.notEqual(a, payloadHash("LOT_RECEIVED", "2026-12-16T01:00:00.000Z", { x: 1, y: 3 }));
  assert.notEqual(a, payloadHash("DEFECT_REPORTED", "2026-12-16T01:00:00.000Z", { x: 1, y: 2 }));
});
