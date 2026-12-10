// 협력사 PPAP 제출 규칙(DEC-QMS-WEB-049-8).
import assert from "node:assert/strict";
import test from "node:test";
import { markNotApplicable, missingForSubmit, ppapFileKey, submissionElements } from "../dist/supplier/ppap-submission.policy.js";

test("elements follow the level matrix", () => {
  assert.deepEqual(submissionElements(4).filter((e) => e.requirement === "SUBMIT").map((e) => e.no), [17, 18]);
  assert.equal(submissionElements(3).filter((e) => e.requirement === "SUBMIT").length, 16);
  assert.throws(() => submissionElements(6), /level/);
});
test("not-applicable needs an allowed element and a real reason; clearing resets the note", () => {
  const els = submissionElements(3);
  assert.throws(() => markNotApplicable(els, 18, true, "PSW는 필수 요소"), /cannot be marked/);
  assert.throws(() => markNotApplicable(els, 17, true, "짧음"), /at least 5/);
  assert.throws(() => markNotApplicable(els, 99, true, "고객 요구 없음"), /Unknown/);
  const na = markNotApplicable(els, 17, true, " 고객 특정 요구 없음 ");
  assert.equal(na.find((e) => e.no === 17).note, "고객 특정 요구 없음");
  assert.equal(markNotApplicable(na, 17, false).find((e) => e.no === 17).note, null);
});
test("submit needs a file or N/A on every required element", () => {
  const els = markNotApplicable(submissionElements(4), 17, true, "고객 특정 요구 없음");
  assert.deepEqual(missingForSubmit(els, new Map()), [18]);
  assert.deepEqual(missingForSubmit(els, new Map([[18, 1]])), []);
  assert.deepEqual(missingForSubmit(submissionElements(4), new Map([[18, 2]])), [17]);
});
test("storage key is content-addressed and rejects odd inputs", () => {
  const id = "01a25deb-2454-76d3-93b1-64c2af538f95", h = "a".repeat(64);
  assert.equal(ppapFileKey("1000", id, h), `1000/supplier-ppap/${id}/${h}.bin`);
  assert.throws(() => ppapFileKey("../x", id, h), /Invalid/);
  assert.throws(() => ppapFileKey("1000", id, "zz"), /Invalid/);
});
