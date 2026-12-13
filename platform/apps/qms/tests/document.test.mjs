// 통제문서 정책(상태전이·3자 직무분리·파일 규칙·발효본 노출)과 계약 반영을 검증한다.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ConflictException, ForbiddenException, UnprocessableEntityException } from "@nestjs/common";
import { assertDistinctSigners, assertDocTransition, assertFileSignature, assertUploaderSubmits, contentDisposition, decodeMultipartName, isDocumentStaff, storageKey, validateUpload, visibleVersions } from "../dist/document/document.policy.js";

const status = (error, code) => (e) => e instanceof error && e.getStatus() === code;

test("invalid transitions are 409, not 500", () => {
  assert.throws(() => assertDocTransition("DRAFT", "APPROVED"), status(ConflictException, 409));
  assert.doesNotThrow(() => assertDocTransition("APPROVED", "APPROVED"));
});

test("author, reviewer and approver must be three different people", () => {
  const v = { authoredBy: "a", reviewedBy: "r" };
  assert.throws(() => assertDistinctSigners("review", "a", v), status(ForbiddenException, 403));
  assert.throws(() => assertDistinctSigners("approve", "a", v), status(ForbiddenException, 403));
  assert.throws(() => assertDistinctSigners("approve", "r", v), status(ForbiddenException, 403));
  assert.doesNotThrow(() => assertDistinctSigners("approve", "p", v));
  assert.throws(() => assertDistinctSigners("release", "a", v), status(ForbiddenException, 403));
  assert.throws(() => assertDistinctSigners("release", "r", v), status(ForbiddenException, 403));
  assert.doesNotThrow(() => assertDistinctSigners("release", "p", v));
});

test("only the uploader of the current file can sign it as author", () => {
  assert.throws(() => assertUploaderSubmits("v", null), status(UnprocessableEntityException, 422));
  assert.throws(() => assertUploaderSubmits("v", "u"), status(ForbiddenException, 403));
  assert.doesNotThrow(() => assertUploaderSubmits("u", "u"));
});

test("file content must match the declared extension", () => {
  assert.doesNotThrow(() => assertFileSignature("pdf", Buffer.from("%PDF-1.7 ...")));
  assert.doesNotThrow(() => assertFileSignature("docx", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14])));
  assert.doesNotThrow(() => assertFileSignature("txt", Buffer.from("plain 텍스트")));
  for (const [ext, buffer] of [["pdf", Buffer.from("MZ")], ["png", Buffer.from("%PDF-")], ["jpg", Buffer.from([0x00, 0x01])], ["txt", Buffer.from([0x41, 0x00, 0x42])]]) {
    assert.throws(() => assertFileSignature(ext, buffer), status(UnprocessableEntityException, 422), ext);
  }
});

test("uploads use an extension allow list and ignore client paths", () => {
  assert.deepEqual(validateUpload("SOP-QA-001 수입검사.PDF", 10, 100), { name: "SOP-QA-001 수입검사.PDF", mime: "application/pdf", ext: "pdf" });
  assert.equal(validateUpload("..\\..\\etc/passwd.txt", 10, 100).name, ".._.._etc_passwd.txt");
  for (const [name, size] of [["run.exe", 10], ["noext", 10], ["a.pdf", 0], ["a.pdf", 101], ["a\u0000.pdf", 10], ["report\u202Efdp.exe", 10], ["line\nbreak.pdf", 10]]) {
    assert.throws(() => validateUpload(name, size, 100), status(UnprocessableEntityException, 422), name);
  }
});

test("latin1-decoded multipart names are restored to UTF-8", () => {
  const garbled = Buffer.from("수입검사 절차_A.pdf", "utf8").toString("latin1");
  assert.equal(decodeMultipartName(garbled), "수입검사 절차_A.pdf");
  assert.equal(decodeMultipartName("수입검사.pdf"), "수입검사.pdf");
  assert.equal(decodeMultipartName("plain.pdf"), "plain.pdf");
  assert.equal(decodeMultipartName("café.pdf"), "café.pdf");
  assert.equal(validateUpload(garbled, 10, 100).name, "수입검사 절차_A.pdf");
});

test("storage keys never contain user input", () => {
  const id = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
  const hash = "a".repeat(64);
  assert.equal(storageKey("1000", id, id, hash), `1000/${id}/${id}/${hash}.bin`);
  assert.throws(() => storageKey("../1000", id, id, hash), status(UnprocessableEntityException, 422));
  assert.throws(() => storageKey("1000", "../../x", id, hash), status(UnprocessableEntityException, 422));
  assert.throws(() => storageKey("1000", id, id, "../x"), status(UnprocessableEntityException, 422));
});

test("content disposition keeps the UTF-8 name and an ASCII fallback", () => {
  assert.equal(contentDisposition('수입검사 "기준".pdf'), `attachment; filename="____ ____.pdf"; filename*=UTF-8''${encodeURIComponent('수입검사 "기준".pdf')}`);
});

test("shop floor roles only see effective versions", () => {
  const versions = [{ status: "SUPERSEDED" }, { status: "EFFECTIVE" }, { status: "DRAFT" }];
  assert.equal(isDocumentStaff(["qms:inspector"]), false);
  assert.equal(isDocumentStaff(["qms:viewer", "qms:reviewer"]), true);
  assert.equal(isDocumentStaff(["platform:admin"]), true);
  assert.deepEqual(visibleVersions(versions, false), [{ status: "EFFECTIVE" }]);
  assert.equal(visibleVersions(versions, true).length, 3);
});

test("document operations are registered with the approved roles", async () => {
  const controller = await readFile(new URL("../src/document/document.controller.ts", import.meta.url), "utf8");
  assert.equal([...controller.matchAll(/@(Get|Post|Put)\("/g)].length, 11);
  for (const [op, role] of [["create", "engineer"], ["upload", "engineer"], ["submit", "engineer"], ["review", "reviewer"], ["approve", "approver"], ["release", "approver"], ["obsolete", "approver"]]) {
    assert.match(controller, new RegExp(`RequireQmsRole\\("qms:${role}"\\)[^\\n]*\\n?\\s*${op}\\(`), op);
  }
});
