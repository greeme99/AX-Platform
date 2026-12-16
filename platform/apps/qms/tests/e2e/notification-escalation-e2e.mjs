// 알림 에스컬레이션(DEC-QMS-WEB-056-2): 기한 초과 CAPA 조치의 단계별 알림(1·7·14일), 중복 없음, 옵트인(구독 없는 회사 제외)을 실 PostgreSQL·OIDC 모드 API와 Mock 수신기로 검증한다.
// p10-e2e와 같은 환경(NOTIFY_* Mock 4051, 짧은 폴링)에서 돌린다. 회사 3000만 에스컬레이션을 켜고 끝나면 끈다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user, company) => (tokens[`${user}@${company}`] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=${company}`)).json()).access_token);
async function call(user, method, path, { body, version, company = "3000" } = {}) {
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

const run = Date.now().toString(36);
const ESC = "escalation.overdue";
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const subscribe = (enabled) => call("qms.engineer", "PUT", "notifications/subscriptions/me", { body: { items: ["SLACK", "TELEGRAM"].map((channel) => ({ eventType: ESC, channel, enabled })) } });
// 회사별 CAPA와 조치(기한 지정)를 만든다.
async function capaWithAction(company, dueDate, tag) {
  const ncr = ok(await call("qms.engineer", "POST", "nonconformances", { company, body: { sourceType: "PROCESS", severity: "MAJOR", description: `esc ${tag} ${run}`, affectedReference: { sourceSystem: "MES", referenceType: "LOT", referenceId: `E-${tag}-${run}` } } }), "ncr");
  const capa = ok(await call("qms.engineer", "POST", "capas", { company, body: { title: `esc ${tag} ${run}`, sourceReference: { sourceSystem: "QMS", referenceType: "NCR", referenceId: ncr.id }, dueDate: day(30) } }), "capa");
  const action = ok(await call("qms.engineer", "POST", `capas/${capa.id}/actions`, { company, version: capa.version, body: { actionType: "CORRECTIVE", description: `조치 ${tag}`, ownerId: "sub-qms.engineer", dueDate } }), "action");
  assert.ok(action?.id, `action id: ${JSON.stringify(action).slice(0, 300)}`);
  return { capa, action };
}
const deliveriesOf = async (id, company = "3000") => ok(await call("qms.viewer", "GET", "notifications/deliveries", { company }), "deliveries").filter((d) => d.recordRef === id);

let l3, l2, future;
await step("구독을 켠 회사: 기한 초과 일수에 맞는 단계로 채널마다 한 번씩 발송", async () => {
  ok(await subscribe(true), "subscribe escalation");
  l3 = await capaWithAction("3000", day(-20), "L3"); // 20일 초과 -> 3단계
  l2 = await capaWithAction("3000", day(-8), "L2"); // 8일 초과 -> 2단계
  future = await capaWithAction("3000", day(5), "FUT"); // 기한 전 -> 대상 아님
  const got3 = await until("L3 delivered", async () => { const d = await deliveriesOf(l3.action.id); return d.length >= 2 && d.every((x) => x.status === "SENT") ? d : null; });
  assert.deepEqual(got3.map((d) => d.channel).sort(), ["SLACK", "TELEGRAM"]);
  assert.ok(got3.every((d) => d.eventType === ESC && d.message.includes("에스컬레이션 3단계") && d.message.includes("20일 초과")), got3[0].message);
  const got2 = await until("L2 delivered", async () => { const d = await deliveriesOf(l2.action.id); return d.length >= 2 ? d : null; });
  assert.ok(got2.every((d) => d.message.includes("에스컬레이션 2단계")), got2[0].message);
  assert.equal((await deliveriesOf(future.action.id)).length, 0, "not overdue");
  await sleep(3500); // 폴링이 몇 번 더 돌아도 같은 단계는 다시 보내지 않는다.
  assert.equal((await deliveriesOf(l3.action.id)).length, 2); assert.equal((await deliveriesOf(l2.action.id)).length, 2);
});

await step("옵트인: 구독이 없는 회사(1000)는 기한이 지나도 에스컬레이션이 없다", async () => {
  const legacy = await capaWithAction("1000", day(-20), "LEG");
  await sleep(4000);
  assert.equal((await deliveriesOf(legacy.action.id, "1000")).length, 0);
});

// 다른 E2E에 영향이 없도록 이 회사의 에스컬레이션 구독을 끈다.
ok(await subscribe(false), "unsubscribe escalation");
console.log(`notification escalation e2e: ${passed}/2 passed`);
