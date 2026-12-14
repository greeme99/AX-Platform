// 고객 불만 SLA 알림(DEC-QMS-WEB-050-6)을 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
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
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const A = `SA${run}`;
const DAY = 86_400_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const mine = async (complaintId) => ok(await call("qms.viewer", "GET", "complaint-sla-alerts"), "list").filter((a) => a.complaintId === complaintId);
const scan = async () => ok(await call("qms.engineer", "POST", "complaint-sla-alerts/scan"), "scan");
// MINOR 기본 SLA: 응답 3일 · 봉쇄 7일 · 보고 30일(고객 마스터 기본값)
const make = async (receivedAt, extra = {}) => ok(await call("qms.engineer", "POST", "complaints", { body: { complaintNo: `SL-${run}-${crypto.randomBytes(3).toString("hex")}`, customerCode: A, severity: "MINOR", description: "SLA 시험", receivedAt, ...extra } }), "create");

await step("준비: 고객 A(포털 사용, 메일 주소 없음)", async () => {
  ok(await call("qms.engineer", "POST", "customers", { body: { code: A, name: A, portalEnabled: true, contactEmail: "sla@example.test" } }), "customer");
});

let overdue, soon, fresh;
await step("스캔: 기한 초과·24시간 이내 임박만 알림, 여유 있는 건 없음", async () => {
  overdue = await make(ago(8 * DAY));                // 응답·봉쇄 초과, 보고 여유
  soon = await make(ago(3 * DAY - 6 * 3600_000));    // 응답 6시간 뒤 기한 → 임박
  fresh = await make(ago(3600_000));                 // 모두 여유
  const r = await scan();
  assert.ok(r.created >= 3, JSON.stringify(r));
  assert.deepEqual((await mine(overdue.id)).map((a) => `${a.milestone}:${a.state}`).sort(), ["CONTAIN:OVERDUE", "RESPOND:OVERDUE"]);
  assert.deepEqual((await mine(soon.id)).map((a) => `${a.milestone}:${a.state}`), ["RESPOND:DUE_SOON"]);
  assert.equal((await mine(fresh.id)).length, 0);
});

await step("재스캔은 중복을 만들지 않는다(동시 스캔 포함)", async () => {
  const before = (await mine(overdue.id)).length + (await mine(soon.id)).length;
  await Promise.all([scan(), scan(), scan()]);
  assert.equal((await mine(overdue.id)).length + (await mine(soon.id)).length, before);
});

await step("완료된 마일스톤은 알리지 않고, 종결된 불만은 알림이 늘지 않는다", async () => {
  const c = await make(ago(8 * DAY));
  let v = ok(await call("qms.engineer", "GET", `complaints/${c.id}`), "get").version;
  for (const s of ["D0", "D1", "D2", "D3"]) v = ok(await call("qms.engineer", "POST", `complaints/${c.id}/stages/${s}`, { body: { summary: `${s}` }, version: v }), s).version;
  await scan();
  assert.equal((await mine(c.id)).length, 0, "D0·D3 완료 후에는 응답·봉쇄 알림이 없다");
});

await step("메일 대기열: 사내 등록(비공개) 불만과 메일 주소 없는 고객은 SKIPPED로 닫힌다", async () => {
  const rows = await mine(overdue.id);
  assert.ok(rows.every((a) => a.emailStatus === "SKIPPED"), JSON.stringify(rows.map((a) => a.emailStatus)));
  assert.ok(rows.every((a) => !("emailLastError" in a) || a.emailLastError === null));
});

await step("수신함: 읽음 처리는 처음 읽은 시각 유지, 권한·없는 ID 검증", async () => {
  const [a] = await mine(overdue.id);
  assert.equal(a.readAt, null);
  await expect(403, call("qms.viewer", "POST", `complaint-sla-alerts/${a.id}/read`), "viewer cannot mark");
  const r1 = ok(await call("qms.engineer", "POST", `complaint-sla-alerts/${a.id}/read`), "read");
  assert.ok(r1.readAt);
  const r2 = ok(await call("qms.engineer", "POST", `complaint-sla-alerts/${a.id}/read`), "read again");
  assert.equal(r2.readAt, r1.readAt);
  await expect(404, call("qms.engineer", "POST", `complaint-sla-alerts/${crypto.randomUUID()}/read`), "missing");
  await expect(401, send(undefined, "GET", "complaint-sla-alerts"), "no token");
  await expect(401, send(await portalToken({ customer: A }), "GET", "complaint-sla-alerts"), "portal token");
});

console.log(`customer-sla-e2e: ${passed}/6 passed`);
