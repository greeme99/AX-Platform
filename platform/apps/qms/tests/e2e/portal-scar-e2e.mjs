// 협력사 포털 SCAR 응답·증빙 업로드(DEC-QMS-WEB-049-4)를 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const internal = {};
const internalToken = async (user) => (internal[user] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=1000`)).json()).access_token);
const portalToken = async (supplier, extra = {}) => (await (await fetch(`${IDP}/__portal-token?${new URLSearchParams({ supplier, ...extra })}`)).json()).access_token;
async function send(token, method, path, { body, version, form, key } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = key ?? crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, headers: res.headers, body: type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}
const call = async (user, ...rest) => send(await internalToken(user), ...rest);
const as = (supplier) => async (...rest) => send(await portalToken(supplier), ...rest);
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${r.body?.toString?.().slice(0, 300)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const A = `SA${run}`, B = `SB${run}`;
const pa = as(A), pb = as(B);
const file = (name, bytes, type = "application/octet-stream") => { const f = new FormData(); f.append("file", new Blob([bytes], { type }), name); return f; };
const pdf = (tag) => Buffer.from(`%PDF-1.4\n% ${tag}\n%%EOF\n`);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`png-${run}`)]);
const xlsx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(`xlsx-${run}`)]);
const due = new Date(Date.now() + 14 * 86400000).toISOString();
const sup = {}, scar = {};
const response = { containment: "격리 완료", rootCause: "공정 편차", correctiveAction: "금형 교체" };
const makeScar = async (supplierCode, tag) => ok(await call("qms.engineer", "POST", "scars", { body: { scarNo: `SC-${run}-${tag}`, supplierCode, title: `포털 SCAR ${tag}`, description: "불량 원인 분석 요청", dueAt: due } }), `scar ${tag}`);

await step("준비: 협력사 A·B와 각자의 SCAR", async () => {
  for (const code of [A, B]) {
    sup[code] = ok(await call("qms.engineer", "POST", "suppliers", { body: { code, name: `협력사 ${code}` } }), `supplier ${code}`);
  }
  scar.a = await makeScar(A, "A1"); scar.b = await makeScar(B, "B1");
});

await step("조회 격리: A는 자기 SCAR만, 타사 SCAR는 404, 내부 필드 비노출", async () => {
  const list = ok(await pa("GET", "portal/scars"), "A list");
  assert.ok(list.some((s) => s.id === scar.a.id) && !list.some((s) => s.id === scar.b.id));
  const one = ok(await pa("GET", `portal/scars/${scar.a.id}`), "A get");
  for (const k of ["issuedBy", "nonconformanceId", "complaintId", "companyCode", "supplierCode", "closedBy"]) assert.ok(!(k in one), `leaked ${k}`);
  await expect(404, pa("GET", `portal/scars/${scar.b.id}`), "A reads B scar");
  await expect(404, pb("GET", `portal/scars/${scar.a.id}`), "B reads A scar");
  await expect(404, pb("GET", `portal/scars/${scar.a.id}/attachments`), "B lists A attachments");
  await expect(404, pb("POST", `portal/scars/${scar.a.id}/attachments`, { form: file("x.pdf", pdf("b")) }), "B uploads to A");
  await expect(404, pb("POST", `portal/scars/${scar.a.id}/response`, { body: response, version: scar.a.version }), "B responds to A");
});

await step("업로드 허용: PDF·PNG·XLSX, 같은 내용 재업로드는 기존 첨부(멱등)", async () => {
  const first = ok(await pa("POST", `portal/scars/${scar.a.id}/attachments`, { form: file("원인분석.pdf", pdf(run)) }), "pdf");
  assert.equal(first.fileMime, "application/pdf"); assert.equal(first.fileSha256, crypto.createHash("sha256").update(pdf(run)).digest("hex"));
  for (const k of ["uploadedBy", "storageKey", "companyCode"]) assert.ok(!(k in first), `leaked ${k}`);
  ok(await pa("POST", `portal/scars/${scar.a.id}/attachments`, { form: file("사진.png", png) }), "png");
  ok(await pa("POST", `portal/scars/${scar.a.id}/attachments`, { form: file("측정.xlsx", xlsx) }), "xlsx");
  const again = ok(await pa("POST", `portal/scars/${scar.a.id}/attachments`, { form: file("다른이름.pdf", pdf(run)) }), "dup");
  assert.equal(again.id, first.id);
  assert.equal(ok(await pa("GET", `portal/scars/${scar.a.id}/attachments`), "list").length, 3);
  // 같은 Idempotency-Key로 다른 파일을 올려도 조용히 버려지지 않는다(업로드는 내용 해시로 멱등).
  const k = crypto.randomUUID(), tok = await portalToken(A), s3 = await makeScar(A, "A3");
  const one = ok(await send(tok, "POST", `portal/scars/${s3.id}/attachments`, { form: file("1.pdf", pdf(`${run}-k1`)), key: k }), "key file1");
  const two = ok(await send(tok, "POST", `portal/scars/${s3.id}/attachments`, { form: file("2.pdf", pdf(`${run}-k2`)), key: k }), "key file2");
  assert.notEqual(one.id, two.id);
});

await step("업로드 거부: 형식·위장·빈 파일·파일 없음 422, 10MB 초과 413", async () => {
  await expect(422, pa("POST", `portal/scars/${scar.a.id}/attachments`, { form: file("a.txt", Buffer.from("hello")) }), "txt");
  await expect(422, pa("POST", `portal/scars/${scar.a.id}/attachments`, { form: file("a.docx", xlsx) }), "docx not allowed in portal");
  await expect(422, pa("POST", `portal/scars/${scar.a.id}/attachments`, { form: file("a.exe", Buffer.from("MZ")) }), "exe");
  await expect(422, pa("POST", `portal/scars/${scar.a.id}/attachments`, { form: file("fake.pdf", Buffer.from("not a pdf at all")) }), "pdf disguise");
  await expect(422, pa("POST", `portal/scars/${scar.a.id}/attachments`, { form: file("fake.png", pdf("x")) }), "png disguise");
  await expect(422, pa("POST", `portal/scars/${scar.a.id}/attachments`, { form: file("empty.pdf", Buffer.alloc(0)) }), "empty");
  await expect(422, pa("POST", `portal/scars/${scar.a.id}/attachments`, { form: new FormData() }), "no file");
  await expect(413, pa("POST", `portal/scars/${scar.a.id}/attachments`, { form: file("big.pdf", Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(10 * 1024 * 1024)])) }), "over 10MB");
});

await step("내려받기는 사내 전용: 협력사·viewer 거부, 사내 역할은 원본·해시 확인", async () => {
  const list = ok(await call("qms.engineer", "GET", `scars/${scar.a.id}/attachments`), "internal list");
  assert.equal(list.length, 3); assert.ok(list.every((a) => a.uploadedBy.startsWith("partner-")));
  const target = list.find((a) => a.fileName === "원인분석.pdf");
  const got = await call("qms.reviewer", "GET", `scar-attachments/${target.id}/file`);
  assert.equal(got.status, 200); assert.deepEqual(got.body, pdf(run));
  assert.equal(got.headers.get("x-content-sha256"), target.fileSha256); assert.equal(got.headers.get("x-content-type-options"), "nosniff");
  await expect(401, send(await portalToken(A), "GET", `scar-attachments/${target.id}/file`), "portal token downloads");
  await expect(401, send(await portalToken(A), "GET", `scars/${scar.a.id}/attachments`), "portal token on internal list");
  await expect(403, call("qms.viewer", "GET", `scar-attachments/${target.id}/file`), "viewer");
  await expect(404, call("qms.engineer", "GET", `scar-attachments/${crypto.randomUUID()}/file`), "unknown id");
});

await step("개수 상한: SCAR당 20개, 21번째 422", async () => {
  const s2 = await makeScar(A, "A2");
  for (let i = 0; i < 20; i++) ok(await pa("POST", `portal/scars/${s2.id}/attachments`, { form: file(`f${i}.pdf`, pdf(`${run}-${i}`)) }), `upload ${i}`);
  await expect(422, pa("POST", `portal/scars/${s2.id}/attachments`, { form: file("f20.pdf", pdf(`${run}-20`)) }), "21st");
});

await step("응답: 직접 입력(channel=PORTAL)·버전 충돌 409·재응답 409·응답 대기 중 업로드 409, 멱등 키는 협력사별", async () => {
  await expect(409, pa("POST", `portal/scars/${scar.a.id}/response`, { body: response, version: 99 }), "stale version");
  await expect(400, pa("POST", `portal/scars/${scar.a.id}/response`, { body: { containment: "x" }, version: scar.a.version }), "missing fields");
  const key = crypto.randomUUID();
  const done = ok(await send(await portalToken(A), "POST", `portal/scars/${scar.a.id}/response`, { body: response, version: scar.a.version, key }), "respond");
  assert.equal(done.status, "RESPONDED"); assert.equal(done.responses[0].channel, "PORTAL"); assert.ok(!("enteredBy" in done.responses[0]));
  await expect(404, send(await portalToken(B), "POST", `portal/scars/${scar.a.id}/response`, { body: response, version: scar.a.version, key }), "B replays A key");
  await expect(409, pa("POST", `portal/scars/${scar.a.id}/response`, { body: response, version: done.version }), "second response");
  await expect(409, pa("POST", `portal/scars/${scar.a.id}/attachments`, { form: file("late.pdf", pdf("late")) }), "upload while responded");
  scar.a = { ...scar.a, version: done.version };
});

await step("검토 반려→재응답→종결: 협력사는 반려 사유만 보고 검토자 ID는 못 본다", async () => {
  const rejected = ok(await call("qms.reviewer", "POST", `scars/${scar.a.id}/review`, { body: { result: "REJECTED", comment: "원인 근거 부족" }, version: scar.a.version }), "reject");
  const seen = ok(await pa("GET", `portal/scars/${scar.a.id}`), "portal view");
  assert.equal(seen.status, "ISSUED"); assert.equal(seen.reviews[0].comment, "원인 근거 부족"); assert.ok(!("reviewedBy" in seen.reviews[0]));
  ok(await pa("POST", `portal/scars/${scar.a.id}/attachments`, { form: file("보완.pdf", pdf(`${run}-redo`)) }), "evidence after reject");
  const again = ok(await pa("POST", `portal/scars/${scar.a.id}/response`, { body: { ...response, rootCause: "보완된 원인" }, version: rejected.version }), "re-respond");
  assert.equal(again.responses.length, 2);
  const closed = ok(await call("qms.reviewer", "POST", `scars/${scar.a.id}/review`, { body: { result: "ACCEPTED" }, version: again.version }), "accept");
  assert.equal(closed.status, "CLOSED");
  await expect(409, pa("POST", `portal/scars/${scar.a.id}/attachments`, { form: file("closed.pdf", pdf("closed")) }), "upload after close");
});

console.log(`portal scar e2e: ${passed} steps passed`);
