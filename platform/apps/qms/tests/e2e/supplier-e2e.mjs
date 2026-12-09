// 협력사 마스터·ASL(DEC-QMS-WEB-049 1단계)을 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user, company = "1000") => (tokens[`${user}@${company}`] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=${company}`)).json()).access_token);
async function call(user, method, path, { body, version, company } = {}) {
  const headers = { authorization: `Bearer ${await token(user, company)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text() };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }


const run = Date.now().toString(36);
const CODE = `ZS${run}`.toUpperCase();
const PRODUCT = "0190f5f8-7c20-7000-8000-00000000a004";
const lotBody = (extra = {}) => ({ inspectionType: "INCOMING", productId: PRODUCT, lotNo: `L-${run}`, quantity: "10", supplierCode: CODE, sourceReference: { sourceSystem: "ERP", referenceType: "PO", referenceId: `PO-${run}` }, ...extra });
let s;

await step("등록: 후보 상태, 중복 409, 형식·권한 오류", async () => {
  s = ok(await call("qms.engineer", "POST", "suppliers", { body: { code: CODE, name: "테스트 협력사", contactEmail: "a@example.com" } }), "create");
  assert.equal(s.status, "CANDIDATE"); assert.equal(s.version, 1);
  await expect(409, call("qms.engineer", "POST", "suppliers", { body: { code: CODE, name: "중복" } }), "dup");
  await expect(400, call("qms.engineer", "POST", "suppliers", { body: { code: "bad code!", name: "x" } }), "code format");
  await expect(400, call("qms.engineer", "POST", "suppliers", { body: { code: `X${run}`, name: "x", contactEmail: "nope" } }), "email");
  await expect(403, call("qms.viewer", "POST", "suppliers", { body: { code: `V${run}`, name: "x" } }), "viewer");
});

await step("수정: 버전 충돌 409, 빈 수정 422", async () => {
  s = ok(await call("qms.engineer", "PATCH", `suppliers/${s.id}`, { body: { name: "테스트 협력사 2" }, version: s.version }), "patch");
  assert.equal(s.version, 2);
  await expect(409, call("qms.engineer", "PATCH", `suppliers/${s.id}`, { body: { name: "x" }, version: 1 }), "stale");
  await expect(422, call("qms.engineer", "PATCH", `suppliers/${s.id}`, { body: {}, version: s.version }), "empty");
});

await step("상태 요청: 같은 상태·CANDIDATE 422, 진행 중 요청 중복 409", async () => {
  await expect(422, call("qms.engineer", "POST", `suppliers/${s.id}/status-requests`, { body: { status: "CANDIDATE", reason: "x" }, version: s.version }), "to candidate");
  s = ok(await call("qms.engineer", "POST", `suppliers/${s.id}/status-requests`, { body: { status: "APPROVED", reason: "심사 통과" }, version: s.version }), "request");
  assert.equal(s.pendingStatus, "APPROVED"); assert.equal(s.status, "CANDIDATE");
  await expect(409, call("qms.engineer", "POST", `suppliers/${s.id}/status-requests`, { body: { status: "HOLD", reason: "x" }, version: s.version }), "second pending");
});

await step("결정: 반려는 사유 필수, 반려 후 상태 유지·이력", async () => {
  await expect(422, call("qms.approver", "POST", `suppliers/${s.id}/status-requests/decision`, { body: { decision: "REJECTED" }, version: s.version }), "reject w/o note");
  s = ok(await call("qms.approver", "POST", `suppliers/${s.id}/status-requests/decision`, { body: { decision: "REJECTED", note: "서류 미비" }, version: s.version }), "reject");
  assert.equal(s.status, "CANDIDATE"); assert.equal(s.pendingStatus, null); assert.equal(s.history.length, 1); assert.equal(s.history[0].outcome, "REJECTED");
  await expect(409, call("qms.approver", "POST", `suppliers/${s.id}/status-requests/decision`, { body: { decision: "APPROVED" }, version: s.version }), "no pending");
});

await step("자기 승인 금지: 같은 사용자가 요청·결정하면 403", async () => {
  s = ok(await call("qms.allrounder", "POST", `suppliers/${s.id}/status-requests`, { body: { status: "APPROVED", reason: "재요청" }, version: s.version }), "request again");
  await expect(403, call("qms.allrounder", "POST", `suppliers/${s.id}/status-requests/decision`, { body: { decision: "APPROVED" }, version: s.version }), "self approve");
});

await step("승인: 다른 승인자가 결정하면 상태 변경·이력 2건", async () => {
  s = ok(await call("qms.approver", "POST", `suppliers/${s.id}/status-requests/decision`, { body: { decision: "APPROVED" }, version: s.version }), "approve");
  assert.equal(s.status, "APPROVED"); assert.equal(s.history.length, 2);
});

await step("보류 협력사 Lot: 확인 없으면 422, 확인하면 게이트 통과", async () => {
  s = ok(await call("qms.engineer", "POST", `suppliers/${s.id}/status-requests`, { body: { status: "HOLD", reason: "PPM 초과" }, version: s.version }), "req hold");
  s = ok(await call("qms.approver", "POST", `suppliers/${s.id}/status-requests/decision`, { body: { decision: "APPROVED" }, version: s.version }), "hold");
  assert.equal(s.status, "HOLD");
  const blocked = await call("qms.inspector", "POST", "inspection-lots", { body: lotBody() });
  assert.equal(blocked.status, 422); assert.match(JSON.stringify(blocked.body), /Supplier is HOLD/);
  const acked = await call("qms.inspector", "POST", "inspection-lots", { body: lotBody({ supplierStatusAcknowledged: true }) });
  assert.ok(!/Supplier is HOLD/.test(JSON.stringify(acked.body)), `ack: ${acked.status} ${JSON.stringify(acked.body)}`);
});

await step("승인 상태 협력사·미등록 코드 Lot은 게이트 영향 없음", async () => {
  const other = await call("qms.inspector", "POST", "inspection-lots", { body: lotBody({ supplierCode: `NOREG${run}`.toUpperCase() }) });
  assert.ok(!/Supplier is/.test(JSON.stringify(other.body)), `unreg: ${other.status} ${JSON.stringify(other.body)}`);
});

await step("목록·조회·미등록 코드 점검", async () => {
  const list = ok(await call("qms.viewer", "GET", `suppliers?q=${CODE}&status=HOLD`), "list");
  assert.equal(list.length, 1);
  assert.equal(ok(await call("qms.viewer", "GET", `suppliers/${s.id}`), "get").code, CODE);
  await expect(404, call("qms.viewer", "GET", `suppliers/${s.id}`, { company: "2000" }), "other company");
  const un = ok(await call("qms.viewer", "GET", "suppliers/unregistered-codes"), "unreg");
  assert.ok(Array.isArray(un.codes) && !un.codes.includes(CODE));
  await expect(400, call("qms.viewer", "GET", "suppliers?status=NOPE"), "bad status");
});

// --- 2단계: 인증서 만료 관리(DEC-QMS-WEB-049-2) ---
const iso = (offsetDays) => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);
let s2, expiredCert;

await step("인증서: 만료 상태 계산·중복 409·날짜 검증·권한", async () => {
  s2 = ok(await call("qms.engineer", "POST", "suppliers", { body: { code: `ZC${run}`.toUpperCase(), name: "인증서 협력사" } }), "create s2");
  const body = { standard: "ISO9001", certNo: `C-${run}`, issuer: "KSA", issuedOn: "2020-01-01", expiresOn: "2020-12-31" };
  expiredCert = ok(await call("qms.engineer", "POST", `suppliers/${s2.id}/certificates`, { body }), "cert");
  assert.equal(expiredCert.state, "EXPIRED");
  await expect(409, call("qms.engineer", "POST", `suppliers/${s2.id}/certificates`, { body }), "dup cert");
  await expect(422, call("qms.engineer", "POST", `suppliers/${s2.id}/certificates`, { body: { ...body, certNo: "X1", expiresOn: "2019-01-01" } }), "expires before issued");
  await expect(422, call("qms.engineer", "POST", `suppliers/${s2.id}/certificates`, { body: { ...body, certNo: "X2", expiresOn: "2026-02-31" } }), "impossible date");
  await expect(400, call("qms.engineer", "POST", `suppliers/${s2.id}/certificates`, { body: { ...body, certNo: "X3", standard: "NOPE" } }), "standard");
  await expect(403, call("qms.viewer", "POST", `suppliers/${s2.id}/certificates`, { body }), "viewer");
});

await step("ASL 연동: 만료 인증서가 있으면 승인 요청 422, 갱신 후 가능", async () => {
  const blocked = await call("qms.engineer", "POST", `suppliers/${s2.id}/status-requests`, { body: { status: "APPROVED", reason: "심사" }, version: s2.version });
  assert.equal(blocked.status, 422); assert.match(JSON.stringify(blocked.body), /Expired certificate/);
  await expect(422, call("qms.engineer", "PATCH", `supplier-certificates/${expiredCert.id}`, { body: { expiresOn: "2020-06-30" }, version: expiredCert.version }), "earlier expiry");
  await expect(409, call("qms.engineer", "PATCH", `supplier-certificates/${expiredCert.id}`, { body: { expiresOn: "2099-01-01" }, version: 99 }), "stale");
  await expect(403, call("qms.viewer", "PATCH", `supplier-certificates/${expiredCert.id}`, { body: { expiresOn: "2099-01-01" }, version: expiredCert.version }), "viewer renew");
  const renewed = ok(await call("qms.engineer", "PATCH", `supplier-certificates/${expiredCert.id}`, { body: { expiresOn: "2099-01-01" }, version: expiredCert.version }), "renew");
  assert.equal(renewed.state, "VALID"); assert.equal(renewed.version, 2);
  ok(await call("qms.engineer", "POST", `suppliers/${s2.id}/status-requests`, { body: { status: "APPROVED", reason: "갱신 확인" }, version: s2.version }), "request ok");
});

await step("만료 임박 목록·필터·타사 격리", async () => {
  ok(await call("qms.engineer", "POST", `suppliers/${s2.id}/certificates`, { body: { standard: "IATF16949", certNo: `I-${run}`, issuer: "TUV", issuedOn: "2020-01-01", expiresOn: iso(30) } }), "soon cert");
  const soon = ok(await call("qms.viewer", "GET", "supplier-certificates?state=EXPIRING"), "expiring list");
  const mine = soon.find((c) => c.certNo === `I-${run}`);
  assert.ok(mine && mine.supplierCode === s2.code && mine.state === "EXPIRING");
  assert.ok(soon.every((c) => c.state === "EXPIRING"));
  assert.equal(ok(await call("qms.viewer", "GET", `suppliers/${s2.id}/certificates`), "per supplier").length, 2);
  await expect(400, call("qms.viewer", "GET", "supplier-certificates?state=NOPE"), "bad state");
  await expect(404, call("qms.viewer", "GET", `suppliers/${s2.id}/certificates`, { company: "2000" }), "other company");
});

console.log(`supplier e2e: ${passed} steps passed`);
