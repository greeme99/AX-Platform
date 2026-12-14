// 고객 추가 정보 요청·회신(DEC-QMS-WEB-050-4)을 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const internal = {};
const internalToken = async (user) => (internal[user] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=1000`)).json()).access_token);
const portalToken = async (params) => (await (await fetch(`${IDP}/__portal-token?${new URLSearchParams(params)}`)).json()).access_token;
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
const as = (customer) => async (...rest) => send(await portalToken({ customer }), ...rest);
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${r.body?.toString?.().slice(0, 300)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }
const run = Date.now().toString(36).toUpperCase();
const A = `IA${run}`, B = `IB${run}`;
const pa = as(A), pb = as(B);
const intake = { customerReference: "RMA-1", lotNo: "L1", quantity: "1", description: "문의 시험", severity: "MINOR" };
let c, q1;

await step("준비 + 질의: 사내 engineer만 작성, 빈 질의 400, 포털 토큰 401", async () => {
  for (const code of [A, B]) ok(await call("qms.engineer", "POST", "customers", { body: { code, name: code, contactEmail: "c@example.com", portalEnabled: true } }), code);
  c = ok(await pa("POST", "customer-portal/complaints", { body: intake }), "create");
  await expect(403, call("qms.viewer", "POST", `complaints/${c.id}/inquiries`, { body: { question: "x" } }), "viewer ask");
  await expect(400, call("qms.engineer", "POST", `complaints/${c.id}/inquiries`, { body: { question: "  " } }), "blank");
  await expect(401, pa("POST", `complaints/${c.id}/inquiries`, { body: { question: "x" } }), "portal on internal");
  q1 = ok(await call("qms.engineer", "POST", `complaints/${c.id}/inquiries`, { body: { question: "사진을 더 주세요" } }), "ask");
  assert.equal(q1.status, "OPEN");
});

await step("고객 조회·회신: 본인만, 타 고객 404, 내부 필드 비노출, 재회신 409(동시 1건)", async () => {
  const l = ok(await pa("GET", `customer-portal/complaints/${c.id}/inquiries`), "list");
  assert.equal(l.length, 1); for (const k of ["askedBy", "askedByName", "companyCode", "answeredBy"]) assert.ok(!(k in l[0]), `leaked ${k}`);
  await expect(404, pb("GET", `customer-portal/complaints/${c.id}/inquiries`), "other list");
  await expect(404, pb("POST", `customer-portal/complaints/${c.id}/inquiries/${q1.id}/answer`, { body: { answer: "x" } }), "other answer");
  await expect(400, pa("POST", `customer-portal/complaints/${c.id}/inquiries/${q1.id}/answer`, { body: { answer: " " } }), "blank answer");
  await expect(401, call("qms.engineer", "POST", `customer-portal/complaints/${c.id}/inquiries/${q1.id}/answer`, { body: { answer: "x" } }), "internal answer");
  const rs = await Promise.all([1, 2, 3].map((i) => pa("POST", `customer-portal/complaints/${c.id}/inquiries/${q1.id}/answer`, { body: { answer: `답${i}` } })));
  assert.equal(rs.filter((r) => r.status < 300).length, 1, JSON.stringify(rs.map((r) => r.status)));
  const i = ok(await call("qms.viewer", "GET", `complaints/${c.id}/inquiries`), "internal list");
  assert.equal(i[0].status, "ANSWERED"); assert.ok(i[0].answeredBy);
  await expect(404, pa("POST", `customer-portal/complaints/${c.id}/inquiries/${crypto.randomUUID()}/answer`, { body: { answer: "x" } }), "missing");
});

await step("상한: 미답변 5건, 총 20건", async () => {
  for (let n = 0; n < 5; n++) ok(await call("qms.engineer", "POST", `complaints/${c.id}/inquiries`, { body: { question: `q${n}` } }), `ask${n}`);
  await expect(422, call("qms.engineer", "POST", `complaints/${c.id}/inquiries`, { body: { question: "6th open" } }), "open cap");
  const open = ok(await pa("GET", `customer-portal/complaints/${c.id}/inquiries`), "list").filter((x) => x.status === "OPEN");
  let total = 6;
  while (total < 20) { for (const o of open.splice(0, 5)) ok(await pa("POST", `customer-portal/complaints/${c.id}/inquiries/${o.id}/answer`, { body: { answer: "a" } }), "ans"); const n = Math.min(5, 20 - total); for (let k = 0; k < n; k++) open.push(ok(await call("qms.engineer", "POST", `complaints/${c.id}/inquiries`, { body: { question: "m" } }), "ask")); total += n; }
  for (const o of open.splice(0)) ok(await pa("POST", `customer-portal/complaints/${c.id}/inquiries/${o.id}/answer`, { body: { answer: "a" } }), "ans");
  await expect(422, call("qms.engineer", "POST", `complaints/${c.id}/inquiries`, { body: { question: "21st" } }), "total cap");
});

await step("비공개 사내 불만 422, 없는 불만 404", async () => {
  const inner = ok(await call("qms.engineer", "POST", "complaints", { body: { complaintNo: `IC-${run}`, customerCode: A, severity: "MINOR", description: "사내 등록", receivedAt: new Date().toISOString() } }), "internal create");
  await expect(422, call("qms.engineer", "POST", `complaints/${inner.id}/inquiries`, { body: { question: "x" } }), "not disclosed");
  await expect(404, call("qms.engineer", "POST", `complaints/${crypto.randomUUID()}/inquiries`, { body: { question: "x" } }), "missing");
});

console.log(`customer-inquiry-e2e: ${passed}/4 passed`);
