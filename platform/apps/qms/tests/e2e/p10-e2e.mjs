// P10 알림(Slack·Telegram)을 실 PostgreSQL·OIDC 모드 API와 Mock 수신기로 검증한다(DEC-QMS-WEB-036). 실행 방법은 tests/e2e/README.md.
// API는 NOTIFY_*를 Mock(4051)로 두고, 짧은 폴링(NOTIFY_POLL_MS=1000)·백오프(NOTIFY_BACKOFF_BASE_MS=500)로 띄운다.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const MOCK = process.env.MOCK_NOTIFY ?? "http://127.0.0.1:4051";
const TG_TOKEN = process.env.NOTIFY_TELEGRAM_BOT_TOKEN ?? "tg-secret-token-123"; // 응답·오류에 없어야 하는 값(검증용으로만 사용)
const SLACK_URL = process.env.NOTIFY_SLACK_WEBHOOK_URL ?? `${MOCK}/slack`;
const tokens = {};
const token = async (user, company = "1000") => (tokens[`${user}@${company}`] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=${company}`)).json()).access_token);
async function call(user, method, path, { body, company } = {}) {
  const headers = { authorization: `Bearer ${await token(user, company)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text() };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)}`); return r.body; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }
const mock = async (path) => (await fetch(`${MOCK}/${path}`)).json();
const deliveriesOf = async (id, user = "qms.viewer", company) => ok(await call(user, "GET", "notifications/deliveries", { company }), "deliveries").filter((d) => d.recordRef === id);
// 조건이 참이 될 때까지 폴링한다.
async function until(label, fn, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs; let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(500); }
  assert.fail(`timeout: ${label}`);
}

const run = Date.now().toString(36);
const KEY = `zn${run}`; // 설명에 넣어 메시지에 없음을 확인하는 고유 문자열
const newNcr = async (company) => ok(await call("qms.engineer", "POST", "nonconformances", { company, body: { sourceType: "PROCESS", severity: "MAJOR", description: `${KEY} 납땜 불량 발생`, affectedReference: { sourceSystem: "MES", referenceType: "LOT", referenceId: `L-${run}` } } }), "ncr");
let ncr, ncrFail, ncrDead;

await step("권한: 상태·이력 조회는 열람 역할만(검사원 403·무토큰 401), 상태 모양", async () => {
  await mock("__reset");
  await expect(403, call("qms.inspector", "GET", "notifications/status"), "inspector status");
  await expect(403, call("qms.inspector", "GET", "notifications/deliveries"), "inspector list");
  assert.equal((await fetch(`${API}/notifications/status`)).status, 401);
  const s = ok(await call("qms.viewer", "GET", "notifications/status"), "status");
  assert.deepEqual(s.channels, [{ channel: "SLACK", enabled: true }, { channel: "TELEGRAM", enabled: true }]);
  assert.equal(s.events.length, 9);
  assert.ok(Number.isInteger(s.digestHour));
  await expect(400, call("qms.viewer", "GET", "notifications/deliveries?status=NOPE"), "bad status");
  await expect(400, call("qms.viewer", "GET", "notifications/deliveries?channel=SMS"), "bad channel");
});

await step("NCR 발행 -> 양 채널 1회씩 수신·SENT, 메시지에 설명 없음", async () => {
  ncr = await newNcr();
  const rows = await until("sent both", async () => { const r = await deliveriesOf(ncr.id); return r.length === 2 && r.every((d) => d.status === "SENT") ? r : null; });
  assert.deepEqual(rows.map((d) => d.channel).sort(), ["SLACK", "TELEGRAM"]);
  for (const d of rows) {
    assert.equal(d.attempts, 1); assert.ok(d.sentAt); assert.equal(d.lastError, null);
    assert.match(d.key, /^outbox:/); assert.equal(d.eventType, "com.ax.qms.nonconformance.raised.v1");
    assert.ok(d.message.includes(ncr.id) && d.message.includes("부적합 발행") && d.message.includes(`/nonconformances/${ncr.id}`), d.message);
    assert.ok(!d.message.includes(KEY) && !d.message.includes("납땜"), "description leaked");
  }
  const got = (await mock("__log")).filter((e) => e.text?.includes(ncr.id));
  assert.equal(got.filter((e) => e.channel === "SLACK").length, 1);
  assert.equal(got.filter((e) => e.channel === "TELEGRAM").length, 1);
  assert.ok(got.every((e) => !e.text.includes(KEY)));
});

await step("폴링이 여러 번 돌아도 같은 이벤트 중복 발송 0", async () => {
  await sleep(4500);
  assert.equal((await mock("__log")).filter((e) => e.text?.includes(ncr.id)).length, 2);
  assert.equal((await deliveriesOf(ncr.id)).length, 2);
});

await step("비밀값: 응답·이력 오류에 Telegram 토큰·Webhook URL 없음", async () => {
  const all = JSON.stringify([ok(await call("qms.viewer", "GET", "notifications/status"), "s"), ok(await call("qms.viewer", "GET", "notifications/deliveries"), "d")]);
  assert.ok(!all.includes(TG_TOKEN), "token leaked");
  assert.ok(!all.includes(SLACK_URL), "webhook leaked");
});

await step("실패 2회 주입 -> 재시도 후 SENT, 채널별 성공 1회", async () => {
  await mock("__fail?n=2");
  ncrFail = await newNcr();
  const rows = await until("retry sent", async () => { const r = await deliveriesOf(ncrFail.id); return r.length === 2 && r.every((d) => d.status === "SENT") ? r : null; });
  assert.ok(rows.some((d) => d.attempts >= 2), JSON.stringify(rows.map((d) => d.attempts)));
  const got = (await mock("__log")).filter((e) => e.text?.includes(ncrFail.id));
  assert.equal(got.filter((e) => e.failed).length, 2);
  assert.equal(got.filter((e) => !e.failed).length, 2);
});

await step("첫 시도+재시도 5회 실패 -> FAILED(오류 정제), 검사원·비승인자 재발송 403", async () => {
  await mock("__fail?n=1000");
  ncrDead = await newNcr();
  const rows = await until("failed both", async () => { const r = await deliveriesOf(ncrDead.id); return r.length === 2 && r.every((d) => d.status === "FAILED") ? r : null; }, 60_000);
  for (const d of rows) {
    assert.equal(d.attempts, 6);
    assert.match(d.lastError, /HTTP 500/);
    assert.ok(d.lastError.length <= 200 && !d.lastError.includes(TG_TOKEN) && !d.lastError.includes("http"), d.lastError);
  }
  const attemptsLogged = (await mock("__log")).filter((e) => e.text?.includes(ncrDead.id)).length;
  assert.equal(attemptsLogged, 12, "6 attempts x 2 channels");
  await sleep(3000);
  assert.equal((await mock("__log")).filter((e) => e.text?.includes(ncrDead.id)).length, 12, "FAILED rows are not retried");
  await mock("__fail?n=0");
  await expect(403, call("qms.inspector", "POST", `notifications/deliveries/${rows[0].id}/resend`), "inspector resend");
  for (const user of ["qms.engineer", "qms.reviewer", "qms.viewer"]) await expect(403, call(user, "POST", `notifications/deliveries/${rows[0].id}/resend`), `${user} resend`);
});

await step("승인자 재발송 -> PENDING -> SENT, SENT 건 재발송 409, 없는 ID 404", async () => {
  const rows = await deliveriesOf(ncrDead.id);
  const target = rows[0];
  const r = ok(await call("qms.approver", "POST", `notifications/deliveries/${target.id}/resend`), "resend");
  assert.equal(r.status, "PENDING");
  const sent = await until("resent", async () => (await deliveriesOf(ncrDead.id)).find((d) => d.id === target.id && d.status === "SENT"));
  assert.equal(sent.attempts, 1);
  await expect(409, call("qms.approver", "POST", `notifications/deliveries/${target.id}/resend`), "resend SENT");
  await expect(404, call("qms.approver", "POST", "notifications/deliveries/00000000-0000-0000-0000-000000000000/resend"), "unknown");
  await expect(400, call("qms.approver", "POST", "notifications/deliveries/not-a-uuid/resend"), "bad uuid");
  const other = rows[1];
  ok(await call("qms.approver", "POST", `notifications/deliveries/${other.id}/resend`), "resend other channel");
  await until("resent other", async () => (await deliveriesOf(ncrDead.id)).every((d) => d.status === "SENT"));
});

await step("타사 격리: 이력 비노출, 재발송 404, 필터 동작", async () => {
  assert.equal((await deliveriesOf(ncr.id, "qms.viewer", "2000")).length, 0);
  const rows = await deliveriesOf(ncrDead.id);
  await expect(404, call("qms.approver", "POST", `notifications/deliveries/${rows[0].id}/resend`, { company: "2000" }), "other company resend");
  const mine = ok(await call("qms.viewer", "GET", "notifications/deliveries?status=SENT&channel=SLACK"), "filter");
  assert.ok(mine.length > 0 && mine.length <= 100 && mine.every((d) => d.status === "SENT" && d.channel === "SLACK"));
});

await step("이력 응답에 설명·토큰 없음", async () => {
  const all = JSON.stringify(ok(await call("qms.viewer", "GET", "notifications/deliveries"), "d"));
  assert.ok(!all.includes(KEY) && !all.includes(TG_TOKEN));
});

await step("일일 요약: 교정 만료·7일 이내 계측기가 있는 신규 회사에 회사별 요약 1건(양 채널), 타사 비노출", async () => {
  // 실행마다 새 회사(같은 날 재실행 시 digest 키 충돌 방지): 만료 1대(60일 전 교정·주기 30일), 7일 이내 1대(25일 전 교정). NOTIFY_DIGEST_HOUR=0 으로 띄운 API가 필요하다.
  const DAY = 86_400_000; const C = `D${Date.now().toString(36).toUpperCase()}`;
  for (const [n, ago] of [["EXP", 60], ["SOON", 25]]) {
    const g = ok(await call("qms.engineer", "POST", "equipment", { company: C, body: { code: `${n}-${run}`.toUpperCase(), name: "요약 검증", equipmentType: "CALIPER", calibrationIntervalDays: 30 } }), "gauge");
    ok(await call("qms.engineer", "POST", `equipment/${g.id}/calibrations`, { company: C, body: { calibratedAt: new Date(Date.now() - ago * DAY).toISOString(), result: "PASS" } }), "calibration");
  }
  await newNcr(C); // 해당 회사 발송 기록이 생겨야 요약 대상 회사가 된다
  const digest = (rows) => rows.filter((d) => d.eventType === "digest.daily");
  const rows = await until("digest", async () => { const r = digest(ok(await call("qms.viewer", "GET", "notifications/deliveries", { company: C }), "list")); return r.length === 2 && r.every((d) => d.status === "SENT") ? r : null; });
  assert.deepEqual(rows.map((d) => d.channel).sort(), ["SLACK", "TELEGRAM"]);
  for (const d of rows) { assert.match(d.key, new RegExp(`^digest:\\d{4}-\\d{2}-\\d{2}:${C}$`)); assert.match(d.message, /교정 만료 7일 이내 1건/); assert.match(d.message, /교정 만료 초과 1건/); }
  assert.equal(digest(ok(await call("qms.viewer", "GET", "notifications/deliveries"), "list 1000")).filter((d) => d.key.endsWith(`:${C}`)).length, 0);
  await sleep(3000);
  assert.equal(digest(ok(await call("qms.viewer", "GET", "notifications/deliveries", { company: C }), "again")).length, 2, "digest sent once per day");
});

console.log(`\np10-e2e: ${passed} steps passed`);
