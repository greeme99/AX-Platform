// 4M 변경관리 순수 규칙(DEC-QMS-WEB-044): 판정 갱신·승인 요청 전제·개정 연결·출처·강화 검사 기간.
import assert from "node:assert/strict";
import test from "node:test";
import { UnprocessableEntityException } from "@nestjs/common";
import { applyVerdicts, assertOrigin, assertReadyToSubmit, assertRevisionsLinked, assertTightenedDone, impactKey } from "../dist/change/change.policy.js";

const is422 = (e) => e instanceof UnprocessableEntityException;
const id1 = "0190f5f8-7c20-7000-8000-000000000001", id2 = "0190f5f8-7c20-7000-8000-000000000002";
const impacts = () => [
  { key: impactKey("INSPECTION_SPEC", id1), itemType: "INSPECTION_SPEC", itemId: id1, itemNo: "IS-1", revision: "A", verdict: "PENDING" },
  { key: impactKey("PFMEA", id2), itemType: "PFMEA", itemId: id2, itemNo: "PF-1", revision: "1", verdict: "PENDING" },
];

test("applyVerdicts updates listed items only, rejects unknown and duplicate keys", () => {
  const next = applyVerdicts(impacts(), [{ key: `INSPECTION_SPEC:${id1}`, verdict: "REVISION_REQUIRED", note: "치수 변경" }]);
  assert.equal(next[0].verdict, "REVISION_REQUIRED");
  assert.equal(next[0].note, "치수 변경");
  assert.equal(next[1].verdict, "PENDING");
  assert.throws(() => applyVerdicts(impacts(), [{ key: `PFMEA:${id1}`, verdict: "NO_IMPACT" }]), is422);
  assert.throws(() => applyVerdicts(impacts(), [{ key: `PFMEA:${id2}`, verdict: "NO_IMPACT" }, { key: `PFMEA:${id2}`, verdict: "REVISION_REQUIRED" }]), is422);
});

test("submit needs every verdict; empty impact list is allowed", () => {
  assert.throws(() => assertReadyToSubmit(impacts()), is422);
  const done = applyVerdicts(impacts(), [{ key: `INSPECTION_SPEC:${id1}`, verdict: "NO_IMPACT" }, { key: `PFMEA:${id2}`, verdict: "REVISION_REQUIRED" }]);
  assertReadyToSubmit(done);
  assertReadyToSubmit([]);
  assert.throws(() => assertRevisionsLinked(done), is422);
  assertRevisionsLinked(done.map((i) => (i.verdict === "REVISION_REQUIRED" ? { ...i, newItemId: id1, newRevision: "2" } : i)));
});

test("origin: SUPPLIER needs supplierCode, INTERNAL must not carry one", () => {
  assertOrigin("SUPPLIER", "SUP-01");
  assertOrigin("INTERNAL", undefined);
  assert.throws(() => assertOrigin("SUPPLIER", undefined), is422);
  assert.throws(() => assertOrigin("INTERNAL", "SUP-01"), is422);
});

test("tightened inspection: N passed lots required, none when not set", () => {
  assertTightenedDone(0, null);
  assertTightenedDone(3, 3);
  assert.throws(() => assertTightenedDone(2, 3), is422);
});
