// 고객 마스터·SLA(DEC-QMS-WEB-050-1)를 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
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
const CODE = `ZC${run}`.toUpperCase();
let c;

await step("등록: 기본 SLA, 중복 409, 형식·권한·포털 조건 오류", async () => {
  c = ok(await call("qms.engineer", "POST", "customers", { body: { code: CODE, name: "테스트 고객", contactEmail: "c@example.com" } }), "create");
  assert.equal(c.version, 1); assert.equal(c.portalEnabled, false); assert.equal(c.active, true);
  assert.deepEqual(c.sla.CRITICAL, { respondDays: 1, containDays: 2, reportDays: 10 });
  await expect(409, call("qms.engineer", "POST", "customers", { body: { code: CODE, name: "중복" } }), "dup");
  await expect(400, call("qms.engineer", "POST", "customers", { body: { code: "bad code!", name: "x" } }), "code format");
  await expect(403, call("qms.viewer", "POST", "customers", { body: { code: `V${run}`, name: "x" } }), "viewer");
  await expect(422, call("qms.engineer", "POST", "customers", { body: { code: `P${run}`, name: "x", portalEnabled: true } }), "portal needs email");
});

await step("SLA 수정: 검증 실패 422, 성공은 버전 증가, 충돌 409", async () => {
  const sla = structuredClone(c.sla);
  const bad = structuredClone(sla); bad.MAJOR.containDays = 1;
  await expect(422, call("qms.engineer", "PATCH", `customers/${c.id}`, { body: { sla: bad }, version: c.version }), "order");
  const partial = { MINOR: sla.MINOR };
  await expect(422, call("qms.engineer", "PATCH", `customers/${c.id}`, { body: { sla: partial }, version: c.version }), "partial");
  sla.MAJOR.reportDays = 14;
  const old = c;
  c = ok(await call("qms.engineer", "PATCH", `customers/${c.id}`, { body: { sla }, version: c.version }), "patch");
  assert.equal(c.version, 2); assert.equal(c.sla.MAJOR.reportDays, 14);
  await expect(409, call("qms.engineer", "PATCH", `customers/${c.id}`, { body: { name: "x" }, version: old.version }), "stale");
  await expect(422, call("qms.engineer", "PATCH", `customers/${c.id}`, { body: {}, version: c.version }), "empty");
});

await step("포털 허용·비활성: 이메일 없이 불가, 비활성 고객은 포털 불가, 동시 수정 하나만 성공", async () => {
  c = ok(await call("qms.engineer", "PATCH", `customers/${c.id}`, { body: { portalEnabled: true }, version: c.version }), "enable");
  assert.equal(c.portalEnabled, true);
  await expect(422, call("qms.engineer", "PATCH", `customers/${c.id}`, { body: { active: false }, version: c.version }), "inactive with portal");
  c = ok(await call("qms.engineer", "PATCH", `customers/${c.id}`, { body: { portalEnabled: false, active: false }, version: c.version }), "deactivate");
  assert.equal(c.active, false);
  const v = c.version;
  const rs = await Promise.all([1, 2, 3].map((i) => call("qms.engineer", "PATCH", `customers/${c.id}`, { body: { name: `동시 ${i}` }, version: v })));
  assert.equal(rs.filter((r) => r.status === 200).length, 1, JSON.stringify(rs.map((r) => r.status)));
  assert.equal(rs.filter((r) => r.status === 409).length, 2);
});

await step("조회: 목록 검색·상세·타 회사 격리·viewer 열람", async () => {
  const list = ok(await call("qms.viewer", "GET", `customers?q=${CODE}`), "list");
  assert.equal(list.length, 1); assert.equal(list[0].code, CODE);
  ok(await call("qms.viewer", "GET", `customers/${c.id}`), "get");
  await expect(404, call("qms.viewer", "GET", `customers/${c.id}`, { company: "2000" }), "other company");
  await expect(400, call("qms.viewer", "GET", "customers/not-a-uuid"), "bad id");
});

console.log(`customer-e2e: ${passed}/4 passed`);
