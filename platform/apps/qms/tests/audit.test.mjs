// 내부감사 점검표 템플릿과 감사 완료·지적 종결 규칙을 검증한다(P7, DEC-QMS-WEB-033).
import assert from "node:assert/strict";
import test from "node:test";
import { UnprocessableEntityException } from "@nestjs/common";
import { assertAuditComplete, assertFindingClosable, checklistFor, STANDARDS } from "../dist/audit/audit.policy.js";

const is422 = (e) => e instanceof UnprocessableEntityException;

test("each standard template has unique sequential codes and clauses", () => {
  for (const s of STANDARDS) {
    const list = checklistFor(s);
    assert.ok(list.length >= 10, s);
    assert.deepEqual(list.map((i) => i.code), list.map((_, i) => `Q${String(i + 1).padStart(2, "0")}`));
    assert.ok(list.every((i) => i.clause && i.question && !i.result));
  }
  assert.notStrictEqual(checklistFor("ISO9001"), checklistFor("ISO9001"), "fresh copy per audit");
});

test("audit completion needs every item answered and nonconformities covered by MAJOR/MINOR", () => {
  const list = checklistFor("VDA63").map((i) => ({ ...i, result: "CONFORM" }));
  assertAuditComplete(list, []);
  const nc = list.map((i, n) => (n === 2 ? { ...i, result: "NONCONFORM" } : i));
  assert.throws(() => assertAuditComplete(nc, []), is422);
  assert.throws(() => assertAuditComplete(nc, [{ checklistCode: "Q03", grade: "OBSERVATION" }]), is422);
  assertAuditComplete(nc, [{ checklistCode: "Q03", grade: "MINOR" }]);
  assert.throws(() => assertAuditComplete([{ ...list[0], result: undefined }, ...list.slice(1)], []), /Q01/);
});

test("finding closes only when actions are settled and MAJOR/MINOR have a verified one", () => {
  assertFindingClosable("OBSERVATION", []);
  assert.throws(() => assertFindingClosable("MAJOR", []), is422);
  assert.throws(() => assertFindingClosable("MINOR", [{ status: "CANCELLED" }]), is422);
  assert.throws(() => assertFindingClosable("MAJOR", [{ status: "VERIFIED" }, { status: "COMPLETED" }]), is422);
  assert.throws(() => assertFindingClosable("OBSERVATION", [{ status: "OPEN" }]), is422);
  assertFindingClosable("MAJOR", [{ status: "VERIFIED" }, { status: "CANCELLED" }]);
});
