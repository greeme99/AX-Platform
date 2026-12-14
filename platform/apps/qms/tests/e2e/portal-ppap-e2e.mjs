// 협력사 PPAP 제출 접수(DEC-QMS-WEB-049-8)를 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const internal = {};
const internalToken = async (user) => (internal[user] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=1000`)).json()).access_token);
const portalToken = async (supplier) => (await (await fetch(`${IDP}/__portal-token?${new URLSearchParams({ supplier })}`)).json()).access_token;
async function send(token, method, path, { body, version, form } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, headers: res.headers, body: type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}
const call = async (user, ...rest) => send(await internalToken(user), ...rest);
const as = (supplier) => async (...rest) => send(await portalToken(supplier), ...rest);
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)}`); return r.body; };
const file = (name, bytes) => { const f = new FormData(); f.append("file", new Blob([bytes]), name); return f; };
const pdf = (tag) => Buffer.from(`%PDF-1.4\n% ${tag}\n%%EOF\n`);
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const A = `PA${run}`, B = `PB${run}`;
const pa = as(A), pb = as(B);
let sub;
const refresh = async () => (sub = ok(await pa("GET", `portal/ppap/${sub.id}`), "get"));

await step("준비: 협력사 A·B, 제출 초안(레벨 4: 요소 17·18만 제출 대상) — 입력 검증·타사 격리", async () => {
  for (const code of [A, B]) ok(await call("qms.engineer", "POST", "suppliers", { body: { code, name: `협력사 ${code}` } }), `supplier ${code}`);
  const body = { partNo: `PN-${run}`, partRevision: "B", level: 4, reason: "신규 부품 초도 제출" };
  await expect(400, pa("POST", "portal/ppap", { body: { ...body, level: 9 } }), "level 9");
  await expect(400, pa("POST", "portal/ppap", { body: { ...body, partNo: "../x" } }), "bad partNo");
  await expect(401, call("qms.engineer", "POST", "portal/ppap", { body }), "internal token on portal");
  sub = ok(await pa("POST", "portal/ppap", { body }), "create");
  assert.equal(sub.status, "DRAFT"); assert.equal(sub.elements.length, 18);
  assert.deepEqual(sub.elements.filter((e) => e.requirement === "SUBMIT").map((e) => e.no), [17, 18]);
  await expect(404, pb("GET", `portal/ppap/${sub.id}`), "B reads A");
  assert.equal(ok(await pb("GET", "portal/ppap"), "B list").length, 0);
  await expect(401, pa("GET", "supplier-ppap"), "portal token on internal route");
});

await step("제출 조건: 파일·N/A 없이 제출 불가, N/A는 허용 요소·사유만, N/A 요소에는 업로드 불가", async () => {
  await expect(422, pa("POST", `portal/ppap/${sub.id}/submit`, { version: sub.version }), "nothing yet");
  await expect(422, pa("PUT", `portal/ppap/${sub.id}/elements/18`, { body: { notApplicable: true, note: "PSW는 필수 요소" }, version: sub.version }), "PSW cannot be N/A");
  await expect(422, pa("PUT", `portal/ppap/${sub.id}/elements/17`, { body: { notApplicable: true }, version: sub.version }), "N/A needs note");
  await expect(400, pa("PUT", `portal/ppap/${sub.id}/elements/abc`, { body: { notApplicable: true, note: "고객 요구 없음" }, version: sub.version }), "non-numeric element");
  await expect(422, pa("PUT", `portal/ppap/${sub.id}/elements/99`, { body: { notApplicable: true, note: "고객 요구 없음" }, version: sub.version }), "unknown element");
  sub = ok(await pa("PUT", `portal/ppap/${sub.id}/elements/17`, { body: { notApplicable: true, note: "고객 특정 요구 없음" }, version: sub.version }), "N/A 17");
  await expect(422, pa("POST", `portal/ppap/${sub.id}/elements/17/files`, { form: file("a.pdf", pdf("na")) }), "upload to N/A");
  const msg = await expect(422, pa("POST", `portal/ppap/${sub.id}/submit`, { version: sub.version }), "PSW missing");
  assert.match(JSON.stringify(msg), /18/);
});

await step("업로드: PDF만 시그니처 확인, 같은 내용 재업로드는 기존 파일(멱등), 형식·위장·빈 파일 422", async () => {
  const first = ok(await pa("POST", `portal/ppap/${sub.id}/elements/18/files`, { form: file("PSW.pdf", pdf(run)) }), "psw");
  assert.equal(first.fileMime, "application/pdf"); assert.equal(first.fileSha256, crypto.createHash("sha256").update(pdf(run)).digest("hex"));
  assert.equal(Object.keys(first).includes("storageKey"), false);
  const again = ok(await pa("POST", `portal/ppap/${sub.id}/elements/18/files`, { form: file("다른이름.pdf", pdf(run)) }), "dup");
  assert.equal(again.id, first.id);
  await expect(422, pa("POST", `portal/ppap/${sub.id}/elements/18/files`, { form: file("run.exe", Buffer.from("MZ")) }), "exe");
  await expect(422, pa("POST", `portal/ppap/${sub.id}/elements/18/files`, { form: file("fake.pdf", Buffer.from("not a pdf")) }), "disguise");
  await expect(422, pa("POST", `portal/ppap/${sub.id}/elements/18/files`, { form: file("empty.pdf", Buffer.alloc(0)) }), "empty");
  await expect(404, pb("POST", `portal/ppap/${sub.id}/elements/18/files`, { form: file("x.pdf", pdf("b")) }), "B uploads to A");
  // 잘못 올린 파일은 초안에서 지울 수 있고, 파일이 있는 요소는 N/A로 못 바꾼다(지운 뒤에는 가능).
  const wrong = ok(await pa("POST", `portal/ppap/${sub.id}/elements/14/files`, { form: file("sample.pdf", pdf(`${run}-w`)) }), "element 14");
  await refresh();
  await expect(422, pa("PUT", `portal/ppap/${sub.id}/elements/14`, { body: { notApplicable: true, note: "샘플 제출 없음" }, version: sub.version }), "N/A with files");
  await expect(404, pb("DELETE", `portal/ppap/${sub.id}/files/${wrong.id}`), "B deletes A file");
  await expect(404, pa("DELETE", `portal/ppap/${sub.id}/files/${crypto.randomUUID()}`), "unknown file");
  ok(await pa("DELETE", `portal/ppap/${sub.id}/files/${wrong.id}`), "delete file");
  await refresh();
  sub = ok(await pa("PUT", `portal/ppap/${sub.id}/elements/14`, { body: { notApplicable: true, note: "샘플 제출 없음" }, version: sub.version }), "N/A 14");
  assert.equal(sub.files.length, 1);
});

await step("제출 → 편집·업로드·재제출 409, 낡은 버전 409", async () => {
  await expect(409, pa("POST", `portal/ppap/${sub.id}/submit`, { version: sub.version - 1 }), "stale");
  sub = ok(await pa("POST", `portal/ppap/${sub.id}/submit`, { version: sub.version }), "submit");
  assert.equal(sub.status, "SUBMITTED");
  await expect(409, pa("POST", `portal/ppap/${sub.id}/submit`, { version: sub.version }), "resubmit");
  await expect(409, pa("POST", `portal/ppap/${sub.id}/elements/18/files`, { form: file("late.pdf", pdf("late")) }), "upload after submit");
  await expect(409, pa("PUT", `portal/ppap/${sub.id}/elements/17`, { body: { notApplicable: false }, version: sub.version }), "edit after submit");
});

await step("사내: 목록·상세·내려받기(권한·무결성), 승인자만 결정, 반려는 사유 필수", async () => {
  const list = ok(await call("qms.viewer", "GET", `supplier-ppap?supplierCode=${A}&status=SUBMITTED`), "list");
  assert.ok(list.some((s) => s.id === sub.id));
  const det = ok(await call("qms.viewer", "GET", `supplier-ppap/${sub.id}`), "detail");
  assert.equal(det.files.length, 1); assert.equal(det.files[0].storageKey, undefined);
  const dl = await call("qms.engineer", "GET", `supplier-ppap-files/${det.files[0].id}/file`);
  assert.equal(dl.status, 200); assert.equal(dl.headers.get("x-content-sha256"), det.files[0].fileSha256); assert.equal(dl.headers.get("x-content-type-options"), "nosniff");
  await expect(403, call("qms.viewer", "GET", `supplier-ppap-files/${det.files[0].id}/file`), "viewer cannot download");
  await expect(401, pa("GET", `supplier-ppap-files/${det.files[0].id}/file`), "portal cannot download");
  await expect(403, call("qms.reviewer", "POST", `supplier-ppap/${sub.id}/review`, { body: { result: "APPROVED" }, version: sub.version }), "reviewer cannot decide");
  await expect(422, call("qms.approver", "POST", `supplier-ppap/${sub.id}/review`, { body: { result: "REJECTED" }, version: sub.version }), "reject needs comment");
  await expect(409, call("qms.approver", "POST", `supplier-ppap/${sub.id}/review`, { body: { result: "APPROVED", comment: "ok" }, version: sub.version - 1 }), "stale decide");
});

await step("반려 → 초안으로 복귀(사유는 협력사에 보이고 검토자 ID는 숨김) → 수정·재제출 → 승인", async () => {
  ok(await call("qms.approver", "POST", `supplier-ppap/${sub.id}/review`, { body: { result: "REJECTED", comment: "PSW 서명 누락" }, version: sub.version }), "reject");
  await refresh();
  assert.equal(sub.status, "DRAFT"); assert.equal(sub.reviews.length, 1); assert.equal(sub.reviews[0].comment, "PSW 서명 누락");
  assert.equal(JSON.stringify(sub).includes("reviewedBy"), false); assert.equal(JSON.stringify(sub).includes("sub-qms"), false);
  const inbox = ok(await pa("GET", "portal/messages"), "inbox");
  assert.ok(inbox.items.some((m) => m.title.includes("반려") && m.link === `/ppap/${sub.id}`), "반려 알림");
  ok(await pa("POST", `portal/ppap/${sub.id}/elements/18/files`, { form: file("PSW-signed.pdf", pdf(`${run}-signed`)) }), "re-upload");
  sub = ok(await pa("POST", `portal/ppap/${sub.id}/submit`, { version: sub.version }), "resubmit");
  const done = ok(await call("qms.approver", "POST", `supplier-ppap/${sub.id}/review`, { body: { result: "APPROVED", comment: "확인 완료" }, version: sub.version }), "approve");
  assert.equal(done.status, "APPROVED"); assert.equal(done.reviews.length, 2);
  await expect(409, call("qms.approver", "POST", `supplier-ppap/${sub.id}/review`, { body: { result: "APPROVED", comment: "again" }, version: done.version }), "decide twice");
  const inbox2 = ok(await pa("GET", "portal/messages"), "inbox2");
  assert.ok(inbox2.items.some((m) => m.title.includes("승인") && !m.title.includes("조건부")), "승인 알림");
  assert.equal(ok(await pb("GET", "portal/messages"), "B inbox").items.some((m) => m.link === `/ppap/${sub.id}`), false);
  await refresh(); assert.equal(sub.status, "APPROVED");
});

console.log(`portal ppap e2e: ${passed} steps passed`);
