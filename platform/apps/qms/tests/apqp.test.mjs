// APQP·PPAP 순수 규칙(DEC-QMS-WEB-046): 산출물 게이트 판정, 증빙 참조, 제출 레벨 매트릭스, N/A·시스템 증빙 규칙.
import assert from "node:assert/strict";
import test from "node:test";
import { UnprocessableEntityException } from "@nestjs/common";
import { applyElementUpdates, assertGateReady, assertReadyToSubmit, assertRef, CATALOG, changeLevel, LEVEL_MATRIX, missingForGate, newDeliverables, newElements, PPAP_ELEMENTS } from "../dist/apqp/apqp.policy.js";

const is422 = (e) => e instanceof UnprocessableEntityException;

test("catalog covers 5 phases; system deliverables are required", () => {
  assert.deepEqual([...new Set(CATALOG.map((c) => c.phase))], [1, 2, 3, 4, 5]);
  for (const c of CATALOG.filter((x) => x.kind === "SYSTEM")) assert.ok(c.required && c.system);
});

test("gate: required deliverables must have evidence; SYSTEM judged from records", () => {
  const d = newDeliverables();
  assert.deepEqual(missingForGate(d, 1, {}), ["PROJECT_PLAN", "DESIGN_GOALS"]);
  const filled = d.map((x) => (x.phase === 1 && x.required ? { ...x, refType: "URL", refUri: "https://x.test/a" } : x));
  assert.deepEqual(missingForGate(filled, 1, {}), []);
  assert.deepEqual(missingForGate(d, 3, { PFMEA: true }), ["PROCESS_FLOW", "CONTROL_PLAN"]);
  assert.throws(() => assertGateReady(["A"], 1), is422);
  assert.doesNotThrow(() => assertGateReady([], 1));
});

test("evidence refs: URL must be http(s), DOCUMENT needs id", () => {
  assert.doesNotThrow(() => assertRef("URL", null, "https://a.b/c"));
  assert.throws(() => assertRef("URL", null, "ftp://a"), is422);
  assert.throws(() => assertRef("URL", null, "javascript:alert(1)"), is422);
  assert.throws(() => assertRef("DOCUMENT", null, null), is422);
  assert.throws(() => assertRef("FOO", "x", null), is422);
});

test("PPAP matrix: 18 elements per level; level 1 needs PSW + appearance only", () => {
  for (const l of [1, 2, 3, 4, 5]) assert.equal(LEVEL_MATRIX[l].length, PPAP_ELEMENTS.length);
  const submit = (l) => newElements(l).filter((e) => e.requirement === "SUBMIT").map((e) => e.no);
  assert.deepEqual(submit(1), [13, 18]);
  assert.equal(submit(3).length, 16);
  assert.throws(() => newElements(6), is422);
  assert.throws(() => newElements(0), is422);
});

test("PPAP submit requires evidence for SUBMIT elements; N/A only where allowed with a note", () => {
  let els = newElements(1);
  assert.throws(() => assertReadyToSubmit(els), (e) => is422(e) && /13, 18/.test(e.message));
  els = applyElementUpdates(els, [{ no: 18, refType: "URL", refUri: "https://x.test/psw" }, { no: 13, notApplicable: true, note: "외관 항목 없음" }]);
  assert.doesNotThrow(() => assertReadyToSubmit(els));
  assert.throws(() => applyElementUpdates(els, [{ no: 18, notApplicable: true, note: "사유 충분히 길게" }]), is422);
  assert.throws(() => applyElementUpdates(els, [{ no: 13, notApplicable: true, note: "짧음" }]), is422);
});

test("PPAP element updates: unknown/duplicate, SYSTEM only for 6/7/9, N/A clears evidence", () => {
  const els = newElements(3);
  assert.throws(() => applyElementUpdates(els, [{ no: 19, refType: "URL", refUri: "https://a.b" }]), is422);
  assert.throws(() => applyElementUpdates(els, [{ no: 1, refType: "URL", refUri: "https://a.b" }, { no: 1, refType: "URL", refUri: "https://a.b" }]), is422);
  assert.throws(() => applyElementUpdates(els, [{ no: 1, refType: "SYSTEM", refId: "x" }]), is422);
  const sys = applyElementUpdates(els, [{ no: 6, refType: "SYSTEM", refId: "11111111-1111-1111-1111-111111111111" }]);
  assert.equal(sys[5].refType, "SYSTEM");
  const na = applyElementUpdates(sys, [{ no: 4, notApplicable: true, note: "DFMEA 고객 소유" }]);
  assert.equal(na[3].notApplicable, true);
  assert.equal(na[3].refType, null);
});

test("changeLevel keeps evidence, swaps requirement", () => {
  const els = applyElementUpdates(newElements(3), [{ no: 1, refType: "URL", refUri: "https://a.b" }]);
  const l1 = changeLevel(els, 1);
  assert.equal(l1[0].requirement, "RETAIN");
  assert.equal(l1[0].refType, "URL");
  assert.throws(() => changeLevel(els, 9), is422);
});
