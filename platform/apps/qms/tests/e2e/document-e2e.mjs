// 실행 중인 QMS API로 문서관리(제정·개정·3자 서명·발효·대체·폐지·무결성·현장 노출)를 검증하는 API E2E. 사용법은 README.md.
// DOCUMENT_STORAGE_DIR(API와 같은 값)를 주면 저장 파일 변조 감지까지 확인한다.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { access, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const API = process.env.QMS_API ?? "http://127.0.0.1:4070/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user) => (tokens[user] ??= (await (await fetch(`${IDP}/__token?user=${user}`)).json()).access_token);

async function call(user, method, path, { body, form, version, key } = {}) {
  const headers = { authorization: `Bearer ${await token(user)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = key ?? crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
  const type = res.headers.get("content-type") ?? "";
  const payload = type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, body: payload, headers: res.headers };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const fileForm = (name, content) => { const form = new FormData(); form.append("file", new Blob([content]), name); return form; };
const sha = (content) => crypto.createHash("sha256").update(content).digest("hex");
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36);
const docNo = `SOP-QA-${run}`;
const pdfA = Buffer.from(`%PDF-1.4\n수입검사 절차 Rev.A ${run}\n%%EOF`);
const pdfB0 = Buffer.from(`%PDF-1.4\n수입검사 절차 Rev.B 초안 ${run}\n%%EOF`);
const pdfB = Buffer.from(`%PDF-1.4\n수입검사 절차 Rev.B ${run} AQL 0.65\n%%EOF`);
let doc, a, b;

await step("문서 제정(DRAFT)과 문서번호 중복 409", async () => {
  doc = ok(await call("qms.engineer", "POST", "documents", { body: { docNo, title: "수입검사 절차", category: "SOP", revision: "A", changeSummary: "제정" } }), "create");
  a = doc.versions[0];
  assert.equal(a.status, "DRAFT");
  assert.equal((await call("qms.engineer", "POST", "documents", { body: { docNo, title: "중복", category: "SOP", revision: "A", changeSummary: "x" } })).status, 409);
  assert.equal((await call("qms.inspector", "POST", "documents", { body: { docNo: `X-${run}`, title: "x", category: "SOP", revision: "A", changeSummary: "x" } })).status, 403);
});

await step("파일 없이 제출 422, 허용 외 확장자 422, 버전 불일치 409, 정상 업로드", async () => {
  assert.equal((await call("qms.engineer", "POST", `document-versions/${a.id}/submit`, { body: { comment: "제출" }, version: a.version })).status, 422);
  assert.equal((await call("qms.engineer", "PUT", `document-versions/${a.id}/file`, { form: fileForm("run.exe", "MZ"), version: a.version })).status, 422);
  assert.equal((await call("qms.engineer", "PUT", `document-versions/${a.id}/file`, { form: fileForm("disguised.pdf", "MZ-not-a-pdf"), version: a.version })).status, 422);
  assert.equal((await call("qms.engineer", "PUT", `document-versions/${a.id}/file`, { form: fileForm("a.pdf", pdfA), version: a.version + 5 })).status, 409);
  a = ok(await call("qms.engineer", "PUT", `document-versions/${a.id}/file`, { form: fileForm("수입검사 절차_A.pdf", pdfA), version: a.version }), "upload");
  assert.equal(a.fileSha256, sha(pdfA));
  assert.equal(a.fileMime, "application/pdf");
  assert.equal(a.fileName, "수입검사 절차_A.pdf");
  assert.equal(a.storageKey, undefined);
});

await step("3자 서명: 작성 → 검토 → 승인 → 발효, 서명마다 본문 해시 결속", async () => {
  a = ok(await call("qms.engineer", "POST", `document-versions/${a.id}/submit`, { body: { comment: "제정 제출" }, version: a.version }), "submit");
  assert.equal(a.status, "IN_REVIEW");
  assert.equal((await call("qms.approver", "POST", `document-versions/${a.id}/approve`, { body: { comment: "검토 전 승인" }, version: a.version })).status, 422);
  a = ok(await call("qms.reviewer", "POST", `document-versions/${a.id}/review`, { body: { result: "APPROVED", comment: "적합" }, version: a.version }), "review");
  a = ok(await call("qms.approver", "POST", `document-versions/${a.id}/approve`, { body: { comment: "승인" }, version: a.version }), "approve");
  assert.equal(a.status, "APPROVED");
  a = ok(await call("qms.approver", "POST", `document-versions/${a.id}/release`, { body: { comment: "교육 완료 후 발효" }, version: a.version }), "release");
  assert.equal(a.status, "EFFECTIVE");
  assert.deepEqual(a.signatures.map((s) => s.meaning), ["AUTHORED", "REVIEWED", "APPROVED", "RELEASED"]);
  assert.deepEqual(a.signatures.map((s) => s.signerName), ["qms.engineer", "qms.reviewer", "qms.approver", "qms.approver"]);
  assert.ok(a.signatures.every((s) => s.contentSha256 === sha(pdfA)));
});

await step("현장(inspector)은 발효본만 보고 내려받는다. 내려받기는 서버 해시 검증", async () => {
  const list = ok(await call("qms.inspector", "GET", `documents?q=${docNo}`), "list");
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].versions.map((v) => v.status), ["EFFECTIVE"]);
  assert.equal(list[0].versions[0].authoredBy, null);
  assert.deepEqual(Object.keys(list[0].versions[0].signatures[0]).sort(), ["contentSha256", "id", "meaning", "role", "signedAt", "signerName"]);
  const file = await call("qms.inspector", "GET", `document-versions/${a.id}/file`);
  assert.equal(file.status, 200);
  assert.ok(Buffer.compare(file.body, pdfA) === 0);
  assert.equal(file.headers.get("x-content-sha256"), sha(pdfA));
  assert.match(file.headers.get("content-disposition"), /filename\*=UTF-8''/);
});

await step("개정 B: 진행 중 개정 중복 409, 보완 요청 반려 후 재제출", async () => {
  b = ok(await call("qms.allrounder", "POST", `documents/${doc.id}/versions`, { body: { revision: "B", changeSummary: "AQL 강화" } }), "new version");
  assert.equal((await call("qms.engineer", "POST", `documents/${doc.id}/versions`, { body: { revision: "C", changeSummary: "x" } })).status, 409);
  assert.equal((await call("qms.engineer", "POST", `documents/${doc.id}/versions`, { body: { revision: "A", changeSummary: "x" } })).status, 409);
  b = ok(await call("qms.allrounder", "PUT", `document-versions/${b.id}/file`, { form: fileForm("SOP_B.pdf", pdfB0), version: b.version }), "upload B0");
  assert.equal((await call("qms.engineer", "POST", `document-versions/${b.id}/submit`, { body: { comment: "대리 제출" }, version: b.version })).status, 403);
  b = ok(await call("qms.allrounder", "POST", `document-versions/${b.id}/submit`, { body: { comment: "개정 제출" }, version: b.version }), "submit B");
  b = ok(await call("qms.reviewer", "POST", `document-versions/${b.id}/review`, { body: { result: "CHANGES_REQUESTED", comment: "근거 보완" }, version: b.version }), "reject B");
  assert.equal(b.status, "DRAFT");
  b = ok(await call("qms.allrounder", "PUT", `document-versions/${b.id}/file`, { form: fileForm("SOP_B.pdf", pdfB), version: b.version }), "upload B");
  // 반려 전 서명된 초안 파일은 내용 해시 경로에 그대로 남아야 한다.
  if (process.env.DOCUMENT_STORAGE_DIR) await access(resolve(process.env.DOCUMENT_STORAGE_DIR, "1000", doc.id, b.id, `${sha(pdfB0)}.bin`));
  b = ok(await call("qms.allrounder", "POST", `document-versions/${b.id}/submit`, { body: { comment: "보완 재제출" }, version: b.version }), "resubmit B");
});

await step("한 사람이 여러 역할을 가져도 작성자 검토·승인, 검토자 승인은 403", async () => {
  assert.equal((await call("qms.allrounder", "POST", `document-versions/${b.id}/review`, { body: { result: "APPROVED", comment: "자기 검토" }, version: b.version })).status, 403);
  b = ok(await call("qms.reviewer", "POST", `document-versions/${b.id}/review`, { body: { result: "APPROVED", comment: "적합" }, version: b.version }), "review B");
  assert.equal((await call("qms.allrounder", "POST", `document-versions/${b.id}/approve`, { body: { comment: "자기 승인" }, version: b.version })).status, 403);
  assert.equal((await call("qms.reviewer", "POST", `document-versions/${b.id}/approve`, { body: { comment: "역할 없음" }, version: b.version })).status, 403);
  b = ok(await call("qms.approver", "POST", `document-versions/${b.id}/approve`, { body: { comment: "승인" }, version: b.version }), "approve B");
});

await step("승인 전 개정은 현장에서 404(존재 비노출), 문서 담당은 열람", async () => {
  assert.equal((await call("qms.inspector", "GET", `document-versions/${b.id}/file`)).status, 404);
  assert.equal((await call("qms.engineer", "GET", `document-versions/${b.id}/file`)).status, 200);
});

await step("B 발효 시 A는 같은 트랜잭션에서 SUPERSEDED, 발효본은 1개", async () => {
  assert.equal((await call("qms.allrounder", "POST", `document-versions/${b.id}/release`, { body: { comment: "작성자 발효" }, version: b.version })).status, 403);
  b = ok(await call("qms.approver", "POST", `document-versions/${b.id}/release`, { body: { comment: "개정 발효" }, version: b.version }), "release B");
  const detail = ok(await call("qms.engineer", "GET", `documents/${doc.id}`), "detail");
  assert.deepEqual(detail.versions.map((v) => [v.revision, v.status]), [["A", "SUPERSEDED"], ["B", "EFFECTIVE"]]);
  assert.equal(detail.effectiveRevision, "B");
  assert.ok(detail.versions[0].supersededAt);
  assert.equal(b.signatures.filter((s) => s.meaning === "CHANGES_REQUESTED").length, 1);
});

if (process.env.DOCUMENT_STORAGE_DIR) {
  await step("저장 파일 변조 시 내려받기 409(무결성 실패)", async () => {
    await writeFile(resolve(process.env.DOCUMENT_STORAGE_DIR, "1000", doc.id, b.id, `${sha(pdfB)}.bin`), Buffer.concat([pdfB, Buffer.from("tampered")]));
    const res = await call("qms.inspector", "GET", `document-versions/${b.id}/file`);
    assert.equal(res.status, 409);
    assert.match(res.body.detail, /integrity/);
    await writeFile(resolve(process.env.DOCUMENT_STORAGE_DIR, "1000", doc.id, b.id, `${sha(pdfB)}.bin`), pdfB);
    assert.equal((await call("qms.inspector", "GET", `document-versions/${b.id}/file`)).status, 200);
  });
}

await step("폐지 후 현장 목록·상세에서 사라짐, 담당자 이력은 보존", async () => {
  assert.equal((await call("qms.approver", "POST", `document-versions/${a.id}/obsolete`, { body: { comment: "대체본 폐지 시도" }, version: 99 })).status, 409);
  b = ok(await call("qms.approver", "POST", `document-versions/${b.id}/obsolete`, { body: { comment: "공정 단종으로 폐지" }, version: b.version }), "obsolete");
  assert.equal(b.status, "OBSOLETE");
  assert.equal((await call("qms.inspector", "GET", `documents?q=${docNo}`)).body.length, 0);
  assert.equal((await call("qms.inspector", "GET", `documents/${doc.id}`)).status, 404);
  const detail = ok(await call("qms.engineer", "GET", `documents/${doc.id}`), "detail");
  assert.deepEqual(detail.versions.map((v) => v.status), ["SUPERSEDED", "OBSOLETE"]);
});

await step("동시 개정 생성은 문서 잠금으로 하나만 성공(나머지 409)", async () => {
  const results = await Promise.all(["C", "D", "E"].map((revision) => call("qms.engineer", "POST", `documents/${doc.id}/versions`, { body: { revision, changeSummary: "동시 개정" } })));
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409]);
  const detail = ok(await call("qms.engineer", "GET", `documents/${doc.id}`), "detail");
  assert.equal(detail.versions.filter((v) => v.status === "DRAFT").length, 1);
});

console.log(`\nDOCUMENT E2E PASS ${passed}`);
