// 고객 종결 확인·재오픈(DEC-QMS-WEB-050-5)을 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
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
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, body: type.includes("json") ? await res.json() : null };
}
const call = async (user, ...rest) => send(await internalToken(user), ...rest);
const as = (customer) => async (...rest) => send(await portalToken({ customer }), ...rest);
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const A = `KA${run}`, B = `KB${run}`;
const pa = as(A), pb = as(B);
const intake = { customerReference: "RMA-5", lotNo: "L5", quantity: "1", description: "종결 확인 시험", severity: "MINOR" };
const STAGES = ["D0", "D1", "D2", "D3", "D4", "D5", "D6", "D7", "D8"];
// 포털 접수 불만을 만들고 D0~upTo까지 사내가 완료한다. 반환: 불만 id
async function complaint(portal, upTo) {
  const c = ok(await portal("POST", "customer-portal/complaints", { body: intake }), "create");
  let version = ok(await call("qms.engineer", "GET", `complaints/${c.id}`), "get").version;
  for (const s of STAGES.slice(0, STAGES.indexOf(upTo) + 1)) version = ok(await call("qms.engineer", "POST", `complaints/${c.id}/stages/${s}`, { body: { summary: `${s} 완료` }, version }), s).version;
  return c.id;
}
const confirm = (portal, id, body) => portal("POST", `customer-portal/complaints/${id}/confirmation`, { body });

await step("준비: 고객 A·B", async () => {
  for (const code of [A, B]) ok(await call("qms.engineer", "POST", "customers", { body: { code, name: code, contactEmail: "c@example.com", portalEnabled: true } }), code);
});

let id1;
await step("종결 전 확인 409, 타 고객 404, 내부 토큰 401, 입력 검증 400/422", async () => {
  id1 = await complaint(pa, "D7");
  await expect(409, confirm(pa, id1, { decision: "ACCEPT", satisfaction: 5 }), "not closed");
  const done = await complaint(pa, "D8");
  await expect(404, confirm(pb, done, { decision: "ACCEPT", satisfaction: 5 }), "other customer");
  await expect(401, call("qms.engineer", "POST", `customer-portal/complaints/${done}/confirmation`, { body: { decision: "ACCEPT", satisfaction: 5 } }), "internal token");
  await expect(400, confirm(pa, done, { decision: "MAYBE", satisfaction: 5 }), "bad decision");
  await expect(400, confirm(pa, done, { decision: "ACCEPT", satisfaction: 6 }), "satisfaction 6");
  await expect(400, confirm(pa, done, { decision: "ACCEPT", satisfaction: 0 }), "satisfaction 0");
  await expect(422, confirm(pa, done, { decision: "REJECT", satisfaction: 4 }), "reject needs comment");
  await expect(422, confirm(pa, done, { decision: "ACCEPT", satisfaction: 2, comment: " " }), "low needs comment");
  assert.equal(ok(await pa("GET", `customer-portal/complaints/${done}`), "get").confirmedAt, null);
});

await step("승인(만족도 4): 종결 유지·confirmedAt 기록, 재확인 409", async () => {
  const id = await complaint(pa, "D8");
  const r = ok(await confirm(pa, id, { decision: "ACCEPT", satisfaction: 4 }), "accept");
  assert.equal(r.reopened, false); assert.equal(r.status, "CLOSED"); assert.ok(r.confirmedAt);
  const v = ok(await pa("GET", `customer-portal/complaints/${id}`), "view");
  assert.equal(v.status, "CLOSED"); assert.ok(v.confirmedAt); assert.equal(v.reopenCount, 0);
  await expect(409, confirm(pa, id, { decision: "REJECT", satisfaction: 1, comment: "x" }), "reconfirm");
});

await step("거부: 재오픈(D4~D8 삭제·재오픈 1회·이력), 사내 재종결 후 다시 확인 가능", async () => {
  const id = await complaint(pa, "D8");
  const r = ok(await confirm(pa, id, { decision: "REJECT", satisfaction: 3, comment: "재발했습니다" }), "reject");
  assert.equal(r.reopened, true); assert.equal(r.status, "IN_PROGRESS"); assert.equal(r.reopenCount, 1);
  const row = ok(await call("qms.viewer", "GET", `complaints/${id}`), "internal get");
  assert.equal(row.status, "IN_PROGRESS"); assert.equal(row.closedAt, null); assert.equal(row.reopenCount, 1);
  assert.deepEqual(Object.keys(row.stages).sort(), ["D0", "D1", "D2", "D3"]);
  assert.equal(row.confirmations.length, 1); assert.equal(row.confirmations[0].comment, "재발했습니다");
  // 재조사 후 다시 D4~D8 완료 → 재종결 → 낮은 만족도(2)도 재오픈
  let version = row.version;
  for (const s of STAGES.slice(4)) version = ok(await call("qms.engineer", "POST", `complaints/${id}/stages/${s}`, { body: { summary: `${s} 재작업` }, version }), s).version;
  const again = ok(await confirm(pa, id, { decision: "ACCEPT", satisfaction: 2, comment: "아직 불만족" }), "low rating");
  assert.equal(again.reopened, true); assert.equal(again.reopenCount, 2);
  assert.equal(ok(await pa("GET", `customer-portal/complaints/${id}`), "view").reopenCount, 2);
});

await step("동시 확인은 한 번만 성공", async () => {
  const id = await complaint(pa, "D8");
  const rs = await Promise.all([1, 2, 3, 4].map(() => confirm(pa, id, { decision: "ACCEPT", satisfaction: 5 })));
  assert.equal(rs.filter((r) => r.status < 300).length, 1, JSON.stringify(rs.map((r) => r.status)));
  assert.ok(rs.filter((r) => r.status >= 300).every((r) => r.status === 409));
});

await step("사내 등록 불만: 공개 전 404", async () => {
  const inner = ok(await call("qms.engineer", "POST", "complaints", { body: { complaintNo: `KI-${run}`, customerCode: A, severity: "MINOR", description: "사내", receivedAt: new Date().toISOString() } }), "internal create");
  await expect(404, confirm(pa, inner.id, { decision: "ACCEPT", satisfaction: 5 }), "undisclosed internal");
});

console.log(`customer-closure-e2e: ${passed}/6 passed`);
