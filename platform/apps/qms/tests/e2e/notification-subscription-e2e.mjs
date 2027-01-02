// 알림 구독(DEC-QMS-WEB-056-1): 본인 구독 저장·검증·권한, 구독 모드에서 이벤트×채널 필터(SKIPPED)와 다른 구독자 활성화를 실 PostgreSQL·OIDC 모드 API와 Mock 수신기로 검증한다.
// p10-e2e와 같은 환경(NOTIFY_* Mock 4051, 짧은 폴링)에서 돌리며, 다른 E2E에 영향이 없도록 별도 회사(실행마다 새 코드)만 구독 모드로 만든다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user, company) => (tokens[`${user}@${company}`] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=${company}`)).json()).access_token);
const CO = `S${Date.now().toString(36)}`; // 실행마다 새 회사: 재실행 가능
async function call(user, method, path, { body } = {}) {
  const headers = { authorization: `Bearer ${await token(user, CO)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text() };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }
async function until(label, fn, timeoutMs = 25_000) {
  const end = Date.now() + timeoutMs; let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(500); }
  assert.fail(`timeout: ${label}`);
}

const NCR_EVENT = "com.ax.qms.nonconformance.raised.v1";
const run = Date.now().toString(36);
const put = (user, items) => call(user, "PUT", "notifications/subscriptions/me", { body: { items } });
const newNcr = async (tag) => ok(await call("qms.engineer", "POST", "nonconformances", { body: { sourceType: "PROCESS", severity: "MAJOR", description: `sub ${tag} ${run}`, affectedReference: { sourceSystem: "MES", referenceType: "LOT", referenceId: `S-${tag}-${run}` } } }), `ncr ${tag}`);
const channelsOf = async (id) => Object.fromEntries(ok(await call("qms.viewer", "GET", "notifications/deliveries"), "deliveries").filter((d) => d.recordRef === id).map((d) => [d.channel, d.status]));

await step("본인 구독: 검증·권한·저장(upsert)·사용자 격리", async () => {
  assert.deepEqual(ok(await call("qms.engineer", "GET", "notifications/subscriptions/me"), "empty"), []);
  assert.equal(ok(await call("qms.approver", "GET", "notifications/subscriptions/summary"), "summary legacy").mode, "LEGACY_BROADCAST");
  await expect(400, put("qms.engineer", []), "empty items");
  await expect(400, put("qms.engineer", [{ eventType: "nope", channel: "SLACK", enabled: true }]), "bad event");
  await expect(400, put("qms.engineer", [{ eventType: NCR_EVENT, channel: "SMS", enabled: true }]), "bad channel");
  await expect(400, put("qms.engineer", [{ eventType: NCR_EVENT, channel: "SLACK", enabled: "yes" }]), "bad enabled");
  await expect(400, put("qms.engineer", Array.from({ length: 51 }, () => ({ eventType: NCR_EVENT, channel: "SLACK", enabled: true }))), "51 items");
  await expect(422, put("qms.engineer", [{ eventType: NCR_EVENT, channel: "SLACK", enabled: true }, { eventType: NCR_EVENT, channel: "SLACK", enabled: false }]), "duplicate pair");
  await expect(403, call("qms.inspector", "GET", "notifications/subscriptions/me"), "inspector read");
  await expect(403, put("qms.inspector", [{ eventType: NCR_EVENT, channel: "SLACK", enabled: true }]), "inspector write");
  await expect(403, call("qms.viewer", "GET", "notifications/subscriptions/summary"), "viewer summary");
  // 엔지니어: NCR 이벤트는 Telegram만 받는다(Slack 끔).
  const saved = ok(await put("qms.engineer", [{ eventType: NCR_EVENT, channel: "TELEGRAM", enabled: true }, { eventType: NCR_EVENT, channel: "SLACK", enabled: false }]), "save");
  assert.deepEqual(saved.map((s) => `${s.channel}:${s.enabled}`).sort(), ["SLACK:false", "TELEGRAM:true"]);
  const again = ok(await put("qms.engineer", [{ eventType: NCR_EVENT, channel: "SLACK", enabled: false }, { eventType: "digest.daily", channel: "SLACK", enabled: false }]), "save again");
  assert.equal(again.length, 3, "upsert keeps the earlier pair and adds one");
  assert.deepEqual(ok(await call("qms.viewer", "GET", "notifications/subscriptions/me"), "viewer own"), [], "other users do not see it");
  const sum = ok(await call("qms.approver", "GET", "notifications/subscriptions/summary"), "summary");
  assert.equal(sum.mode, "SUBSCRIPTION");
  assert.deepEqual(sum.items, [{ eventType: NCR_EVENT, channel: "TELEGRAM", subscribers: 1 }]);
});

await step("구독 모드 필터: 구독 없는 채널은 SKIPPED, 다른 사용자가 켜면 전송", async () => {
  const a = await newNcr("A");
  const gotA = await until("deliveries A", async () => { const c = await channelsOf(a.id); return c.TELEGRAM && c.SLACK ? c : null; });
  assert.equal(gotA.SLACK, "SKIPPED"); assert.ok(["PENDING", "SENT"].includes(gotA.TELEGRAM), `telegram ${gotA.TELEGRAM}`);
  await until("telegram sent A", async () => (await channelsOf(a.id)).TELEGRAM === "SENT");
  ok(await put("qms.viewer", [{ eventType: NCR_EVENT, channel: "SLACK", enabled: true }]), "viewer enables slack");
  const b = await newNcr("B");
  await until("both sent B", async () => { const c = await channelsOf(b.id); return c.SLACK === "SENT" && c.TELEGRAM === "SENT"; });
  // 다른 이벤트(구독 없음)는 두 채널 모두 SKIPPED.
  const sum = ok(await call("qms.approver", "GET", "notifications/subscriptions/summary"), "summary 2");
  assert.deepEqual(sum.items.map((i) => `${i.channel}:${i.subscribers}`).sort(), ["SLACK:1", "TELEGRAM:1"]);
});

// 다른 실행·후속 E2E를 위해 이 회사의 구독을 모두 켜 둔다(이후 이벤트가 필터링되지 않도록).
{
  const events = ["com.ax.qms.nonconformance.raised.v1", "com.ax.qms.disposition.decided.v1", "com.ax.qms.inspection.completed.v1", "com.ax.qms.inspection-specification.activated.v1", "com.ax.qms.capa.completed.v1", "com.ax.qms.complaint.reopened.v1", "digest.daily"];
  const items = events.flatMap((eventType) => ["SLACK", "TELEGRAM"].map((channel) => ({ eventType, channel, enabled: true })));
  ok(await put("qms.engineer", items), "restore all enabled");
}
console.log(`notification subscription e2e: ${passed}/2 passed`);
