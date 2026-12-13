// 협력사 감사 점검표·완료·종결 규칙(DEC-QMS-WEB-049-7).
import assert from "node:assert/strict";
import test from "node:test";
import { sqaChecklist, sqaIncomplete, sqaNotClosable } from "../dist/supplier/sqa.policy.js";

const answered = (over = {}) => sqaChecklist().map((i) => ({ ...i, result: "CONFORM", ...(over[i.code] ? { result: over[i.code] } : {}) }));
test("checklist is a fresh copy with unique codes", () => {
  const a = sqaChecklist(); a[0].result = "CONFORM";
  assert.equal(sqaChecklist()[0].result, undefined);
  assert.equal(new Set(a.map((i) => i.code)).size, a.length);
});
test("incomplete until every item is answered and every nonconformity has a MAJOR/MINOR finding", () => {
  assert.match(sqaIncomplete(sqaChecklist(), []), /not answered/);
  assert.equal(sqaIncomplete(answered(), []), null);
  assert.match(sqaIncomplete(answered({ Q01: "NONCONFORM" }), []), /Q01/);
  assert.match(sqaIncomplete(answered({ Q01: "NONCONFORM" }), [{ checklistCode: "Q01", grade: "OBSERVATION" }]), /Q01/);
  assert.equal(sqaIncomplete(answered({ Q01: "NONCONFORM" }), [{ checklistCode: "Q01", grade: "MINOR" }]), null);
});
test("closable only when every MAJOR/MINOR finding has a closed SCAR", () => {
  const f = [{ no: "A-F01", grade: "MAJOR", scarId: "s1" }, { no: "A-F02", grade: "OBSERVATION" }, { no: "A-F03", grade: "MINOR" }];
  assert.match(sqaNotClosable(f, new Map([["s1", "CLOSED"]])), /A-F03/);
  assert.match(sqaNotClosable(f.slice(0, 1), new Map([["s1", "RESPONDED"]])), /A-F01/);
  assert.equal(sqaNotClosable(f.slice(0, 2), new Map([["s1", "CLOSED"]])), null);
  assert.equal(sqaNotClosable([], new Map()), null);
});
