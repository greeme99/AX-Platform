// 협력사 포털 기반(DEC-QMS-WEB-049-3): 별도 realm 토큰·supplier_code 클레임 격리를 실 PostgreSQL·OIDC 모드 API에서 검증한다.
// 포털 realm 발급기관이 설정된 API(OIDC_PORTAL_ISSUER, 기본 4071)와 Mock Keycloak(8081)이 필요하다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const internal = {};
const internalToken = async (user) => (internal[user] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=1000`)).json()).access_token);
const portalToken = async (params) => (await (await fetch(`${IDP}/__portal-token?${new URLSearchParams(params)}`)).json()).access_token;
async function send(token, method, path, { body, version } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text() };
}
const call = async (user, ...rest) => send(await internalToken(user), ...rest);
const portal = async (params, path) => send(await portalToken(params), "GET", `portal/${path}`);
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const A = `PA${run}`, B = `PB${run}`, T = `PT${run}`;
const sup = {};

await step("준비: 협력사 3곳(A·B 인증서, T 해지)", async () => {
  for (const [code, name] of [[A, "포털 A"], [B, "포털 B"], [T, "포털 T"]]) sup[code] = ok(await call("qms.engineer", "POST", "suppliers", { body: { code, name, contactEmail: `${code.toLowerCase()}@example.com` } }), `create ${code}`);
  for (const [code, certNo] of [[A, `CA-${run}`], [B, `CB-${run}`]]) ok(await call("qms.engineer", "POST", `suppliers/${sup[code].id}/certificates`, { body: { standard: "ISO9001", certNo, issuer: "KSA", issuedOn: "2024-01-01", expiresOn: "2099-01-01" } }), `cert ${code}`);
  const req = ok(await call("qms.engineer", "POST", `suppliers/${sup[T].id}/status-requests`, { body: { status: "TERMINATED", reason: "거래 종료" }, version: sup[T].version }), "req T");
  ok(await call("qms.approver", "POST", `suppliers/${sup[T].id}/status-requests/decision`, { body: { decision: "APPROVED" }, version: req.version }), "terminate T");
});

await step("토큰 경계: 토큰 없음 401, 내부 토큰은 포털 401, 포털 토큰은 내부 API 401", async () => {
  await expect(401, send(undefined, "GET", "portal/supplier"), "no token");
  await expect(401, send(await internalToken("qms.allrounder"), "GET", "portal/supplier"), "internal token on portal");
  const pt = await portalToken({ supplier: A, user: "a.user" });
  await expect(401, send(pt, "GET", "suppliers"), "portal token on internal list");
  await expect(401, send(pt, "POST", "suppliers", { body: { code: `Z${run}`, name: "x" } }), "portal token on internal write");
  await expect(401, send(pt, "GET", `suppliers/${sup[B].id}`), "portal token on internal detail");
});

await step("포털 토큰 검증: 잘못된 발급기관·클라이언트 401, 코드 클레임 없음 403, 형식 오류 403", async () => {
  await expect(401, portal({ supplier: A, iss: "http://localhost:8081/realms/other" }, "supplier"), "wrong issuer");
  await expect(401, portal({ supplier: A, azp: "ax-qms-api" }, "supplier"), "wrong azp");
  await expect(403, portal({ user: "nocode" }, "supplier"), "no code claim");
  await expect(403, portal({ supplier: "bad code!" }, "supplier"), "bad code format");
  await expect(403, portal({ customer: "CUST1" }, "supplier"), "customer token on supplier route");
});

await step("격리: 각 협력사는 자기 정보·인증서만, 내부 메모 비노출", async () => {
  const a = ok(await portal({ supplier: A }, "supplier"), "A profile");
  assert.equal(a.code, A); assert.equal(a.name, "포털 A"); assert.equal(a.status, "CANDIDATE");
  for (const k of ["id", "history", "pendingReason", "pendingBy", "createdBy", "version"]) assert.ok(!(k in a), `leaked ${k}`);
  const aCerts = ok(await portal({ supplier: A }, "certificates"), "A certs");
  assert.deepEqual(aCerts.map((c) => c.certNo), [`CA-${run}`]);
  for (const k of ["createdBy", "companyCode", "supplierId", "version"]) assert.ok(!(k in aCerts[0]), `cert leaked ${k}`);
  const bCerts = ok(await portal({ supplier: B }, "certificates"), "B certs");
  assert.deepEqual(bCerts.map((c) => c.certNo), [`CB-${run}`]);
  assert.equal(ok(await portal({ supplier: B }, "supplier"), "B profile").code, B);
});

await step("미등록·타사·해지: 404 / 404 / 403", async () => {
  await expect(404, portal({ supplier: `NOREG${run}` }, "supplier"), "unregistered");
  await expect(404, portal({ supplier: A, company: "2000" }, "supplier"), "same code other company");
  await expect(403, portal({ supplier: T }, "supplier"), "terminated profile");
  await expect(403, portal({ supplier: T }, "certificates"), "terminated certs");
});

console.log(`portal e2e: ${passed} steps passed`);
