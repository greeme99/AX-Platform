// 알림 이력(DEC-QMS-WEB-056-4): 일일 요약(digest.daily) 이력 필터·건수 제한, 발송 요약(상태·채널·이벤트별, 성공률), 입력 검증·권한·회사 격리를 실 PostgreSQL·OIDC 모드 API와
// p10-e2e와 같은 환경(NOTIFY_* Mock 4051, 짧은 폴링, NOTIFY_DIGEST_HOUR=0)에서 돌린다. 실행마다 새 회사 코드를 쓴다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const CO = `H${Date.now().toString(36)}`;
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

const run = Date.now().toString(36);
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const get = (path, { user = "qms.viewer", company = CO } = {}) => call(user, "GET", path, { company });
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
await step("일일 요약 이력: 필터(이벤트·상태·건수·기간)·입력 검증", async () => {
  // 릴레이는 알림 기록이 생긴 회사만 일일 요약 대상으로 보고, 그 시점 집계가 0건이면 그날은 건너뛴다. 그래서 기한 초과 조치를 먼저 만들고 NCR 알림으로 회사를 나타나게 한다.
  const capa = ok(await call("qms.engineer", "POST", "capas", { body: { title: `hist ${run}`, sourceReference: { sourceSystem: "QMS", referenceType: "NCR", referenceId: crypto.randomUUID() }, dueDate: day(30) } }), "capa");
  ok(await call("qms.engineer", "POST", `capas/${capa.id}/actions`, { version: capa.version, body: { actionType: "CORRECTIVE", description: `조치 ${run}`, ownerId: "sub-qms.engineer", dueDate: day(-3) } }), "action");
  ok(await call("qms.engineer", "POST", "nonconformances", { body: { sourceType: "PROCESS", severity: "MAJOR", description: `hist ${run}`, affectedReference: { sourceSystem: "MES", referenceType: "LOT", referenceId: `H-${run}` } } }), "ncr"); // NCR 알림 2건 -> 일일 요약 2건
  const digests = await until("digest delivered", async () => { const d = ok(await get("notifications/deliveries?eventType=digest.daily"), "digests"); return d.length >= 2 && d.every((x) => x.status === "SENT") ? d : null; });
  assert.deepEqual(digests.map((d) => d.channel).sort(), ["SLACK", "TELEGRAM"]);
  assert.ok(digests.every((d) => d.eventType === "digest.daily" && d.message.startsWith("[AX-QMS] 일일 요약")), digests[0].message);
  assert.equal(ok(await get("notifications/deliveries?eventType=digest.daily&limit=1"), "limit").length, 1);
  assert.ok(ok(await get("notifications/deliveries"), "all").length >= 4, "ncr 2 + digest 2");
  assert.equal(ok(await get("notifications/deliveries?eventType=digest.daily&channel=SLACK&status=SENT"), "combo").length, 1);
  assert.equal(ok(await get(`notifications/deliveries?from=${encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString())}`), "future").length, 0);
  assert.equal(ok(await get(`notifications/deliveries?from=${encodeURIComponent(new Date(Date.now() - 3_600_000).toISOString())}&eventType=digest.daily`), "recent").length, 2);
  for (const bad of ["eventType=nope", "limit=0", "limit=501", "limit=x", "from=yesterday", "to=2026-13-45"]) await expect(400, get(`notifications/deliveries?${bad}`), bad);
  await expect(422, get("notifications/deliveries?from=2026-12-02&to=2026-12-01"), "from after to");
  assert.equal(ok(await get("notifications/deliveries?eventType=digest.daily", { company: `${CO}x` }), "other company").length, 0, "isolation");
});

await step("발송 요약: 상태·채널·이벤트별 건수·성공률·범위 검증·권한·회사 격리", async () => {
  const s = ok(await get("notifications/deliveries/summary"), "summary");
  assert.ok(s.total >= 4 && s.byStatus.SENT >= 4 && s.byStatus.FAILED === 0, JSON.stringify(s.byStatus));
  assert.equal(s.total, s.byStatus.PENDING + s.byStatus.SENT + s.byStatus.FAILED + s.byStatus.SKIPPED);
  assert.equal(s.successRate, 1);
  assert.ok(s.byChannel.some((r) => r.channel === "SLACK" && r.status === "SENT" && r.count >= 2) && s.byChannel.some((r) => r.channel === "TELEGRAM" && r.status === "SENT"));
  assert.ok(s.byEvent.some((r) => r.eventType === "digest.daily" && r.status === "SENT" && r.count === 2), JSON.stringify(s.byEvent));
  assert.equal(s.retriedSent, 0); assert.equal(s.pendingRetry, 0); assert.equal(s.oldestPendingAt, null);
  assert.equal(new Date(s.to) - new Date(s.from), 7 * 86_400_000, "default 7 days");
  const empty = ok(await get("notifications/deliveries/summary", { company: `${CO}x` }), "other company");
  assert.equal(empty.total, 0); assert.equal(empty.successRate, null);
  assert.equal(ok(await get(`notifications/deliveries/summary?from=${encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 2 * 86_400_000).toISOString())}`), "future").total, 0);
  await expect(422, get("notifications/deliveries/summary?from=2026-12-02&to=2026-12-01"), "from after to");
  await expect(422, get("notifications/deliveries/summary?from=2026-01-01&to=2026-12-01"), "over 90 days");
  await expect(400, get("notifications/deliveries/summary?from=yesterday"), "bad date");
  await expect(403, get("notifications/deliveries/summary", { user: "qms.inspector" }), "inspector");
  ok(await get("notifications/deliveries/summary", { user: "qms.approver" }), "approver");
});

console.log(`notification history e2e: ${passed}/2 passed`);
