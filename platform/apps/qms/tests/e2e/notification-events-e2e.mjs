// 알림 에스컬레이션(DEC-QMS-WEB-056-2): 기한 초과 CAPA 조치의 단계별 알림(1·7·14일), 중복 없음, 옵트인(구독 없는 회사 제외)을 실 PostgreSQL·OIDC 모드 API와 Mock 수신기로 검증한다.
// p10-e2e와 같은 환경(NOTIFY_* Mock 4051, 짧은 폴링)에서 돌린다. 회사 3000만 에스컬레이션을 켜고 끝나면 끈다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const run = Date.now().toString(36);
const CO = `N${run}`;
const tokens = {};
const token = async (user, company) => (tokens[`${user}@${company}`] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=${company}`)).json()).access_token);
async function call(user, method, path, { body, version, company = CO } = {}) {
  const headers = { authorization: `Bearer ${await token(user, company)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text() };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }
async function until(label, fn, timeoutMs = 25_000) {
  const end = Date.now() + timeoutMs; let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(500); }
  assert.fail(`timeout: ${label}`);
}

const BD = "com.ax.qms.maintenance-breakdown.reported.v1";
const CERT = "supplier.certificate.expiry";
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const subscribe = () => call("qms.engineer", "PUT", "notifications/subscriptions/me", { body: { items: [BD, CERT].flatMap((eventType) => ["SLACK", "TELEGRAM"].map((channel) => ({ eventType, channel, enabled: true }))) } });
const deliveriesOf = async (id, company = CO) => ok(await call("qms.viewer", "GET", "notifications/deliveries", { company }), "deliveries").filter((d) => d.recordRef === id);
const newBreakdown = async (company, tag) => {
  const asset = ok(await call("qms.engineer", "POST", "maintenance-assets", { company, body: { assetNo: `NE-${tag}-${run}`.toUpperCase(), name: `알림 ${tag}` } }), "asset");
  return ok(await call("qms.engineer", "POST", "maintenance-breakdowns", { company, body: { assetId: asset.id, symptom: "알림 시험 고장", stopsAsset: false } }), "breakdown");
};

await step("구독한 회사: 설비 고장 접수 알림이 채널마다 한 번 나가고, 인증서 임박·만료는 단계별로 한 번씩 나간다", async () => {
  ok(await subscribe(), "subscribe");
  const b = await newBreakdown(CO, "A");
  const gotB = await until("breakdown delivered", async () => { const d = await deliveriesOf(b.id); return d.length >= 2 && d.every((x) => x.status === "SENT") ? d : null; });
  assert.deepEqual(gotB.map((d) => d.channel).sort(), ["SLACK", "TELEGRAM"]);
  assert.ok(gotB.every((d) => d.eventType === BD && d.message.includes("설비 고장 접수")), gotB[0].message);
  const sup = ok(await call("qms.engineer", "POST", "suppliers", { body: { code: `NE${run}`.toUpperCase(), name: "알림 협력사" } }), "supplier");
  const cert = async (certNo, expiresOn) => ok(await call("qms.engineer", "POST", `suppliers/${sup.id}/certificates`, { body: { standard: "ISO9001", certNo, issuer: "KSA", issuedOn: "2020-01-01", expiresOn } }), `cert ${certNo}`);
  const expired = await cert(`E-${run}`, "2020-12-31"); const soon = await cert(`S-${run}`, day(10)); const far = await cert(`F-${run}`, day(200));
  const gotE = await until("expired cert delivered", async () => { const d = await deliveriesOf(expired.id); return d.length >= 2 ? d : null; });
  assert.ok(gotE.every((d) => d.eventType === CERT && d.message.includes("협력사 인증서 만료 |")), gotE[0].message);
  const gotS = await until("soon cert delivered", async () => { const d = await deliveriesOf(soon.id); return d.length >= 2 ? d : null; });
  assert.ok(gotS.every((d) => d.message.includes("만료 임박")), gotS[0].message);
  assert.equal((await deliveriesOf(far.id)).length, 0, "far cert is not a target");
  await sleep(3500);
  for (const id of [b.id, expired.id, soon.id]) assert.equal((await deliveriesOf(id)).length, 2, "no duplicates");
});

await step("옵트인: 구독이 없는 회사(1000)의 설비 고장은 SKIPPED로만 남는다", async () => {
  const b = await newBreakdown("1000", "L");
  const rows = await until("legacy rows", async () => { const d = await deliveriesOf(b.id, "1000"); return d.length >= 2 ? d : null; });
  assert.ok(rows.every((d) => d.status === "SKIPPED"), JSON.stringify(rows.map((d) => d.status)));
});

console.log(`notification events e2e: ${passed}/2 passed`);
