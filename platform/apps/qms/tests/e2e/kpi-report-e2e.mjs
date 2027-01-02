// 저장 KPI 리포트(DEC-QMS-WEB-057-4): 저장·수동 실행·보관·정기 발행·알림을 실 PostgreSQL·OIDC 모드 API에서 검증한다.
// 실행마다 새 회사 코드를 쓰므로 건수가 정확히 맞는다. 정기 발행·알림은 p10-e2e와 같은 환경(NOTIFY_* Mock 4051, 짧은 폴링, NOTIFY_DIGEST_HOUR=0)이 필요하다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const run = Date.now().toString(36).toUpperCase();
const CO = `K${run}`;
const tokens = {};
const token = async (user, company) => (tokens[`${user}@${company}`] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=${company}`)).json()).access_token);
async function call(user, method, path, { body, version, company = CO } = {}) {
  const headers = { authorization: `Bearer ${await token(user, company)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : new TextDecoder("utf-8", { ignoreBOM: true }).decode(await res.arrayBuffer()), headers: res.headers };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(label, fn, timeoutMs = 25_000) {
  const end = Date.now() + timeoutMs; let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(500); }
  assert.fail(`timeout: ${label}`);
}
const KPI_EVENT = "kpi.report.published";
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const create = (body, user = "qms.engineer", company = CO) => call(user, "POST", "kpi/reports", { body, company });
const base = { name: "주간 품질", report: "DASHBOARD", windowDays: 7, schedule: "NONE" };

await step("저장·검증·권한: 만들기 201, 잘못된 입력 400/422, 열람 역할만 목록, 검사원 403", async () => {
  const r = ok(await create(base), "create");
  assert.equal(r.status, "ACTIVE"); assert.equal(r.granularity, "WEEK"); assert.equal(r.windowDays, 7); assert.equal(r.companyCode, CO);
  await expect(400, create({ ...base, name: "" }), "empty name");
  await expect(400, create({ ...base, report: "NOPE" }), "bad report");
  await expect(400, create({ ...base, windowDays: 0 }), "window 0");
  await expect(400, create({ ...base, windowDays: 367 }), "window 367");
  await expect(400, create({ ...base, schedule: "HOURLY" }), "bad schedule");
  await expect(422, create({ ...base, granularity: "MONTH" }), "granularity on dashboard");
  await expect(403, create(base, "qms.viewer"), "viewer create");
  const list = await expect(200, call("qms.viewer", "GET", "kpi/reports"), "list");
  assert.equal(list.length, 1); assert.equal(list[0].id, r.id);
  await expect(403, call("qms.inspector", "GET", "kpi/reports"), "inspector list");
  assert.equal((await expect(200, call("qms.viewer", "GET", "kpi/reports", { company: `${CO}X` }), "other company")).length, 0);
});

await step("수동 실행: 어제까지 최근 N일 CSV 이력, 다운로드·회사 격리·404", async () => {
  const rep = (await call("qms.viewer", "GET", "kpi/reports")).body[0];
  const run = ok(await call("qms.engineer", "POST", `kpi/reports/${rep.id}/run`), "run");
  assert.equal(run.trigger, "MANUAL"); assert.equal(run.scheduledFor, null); assert.equal(run.fromDate, day(-7)); assert.equal(run.toDate, day(-1));
  assert.ok(run.bytes > 20 && !("csv" in run), "meta only");
  ok(await call("qms.approver", "POST", `kpi/reports/${rep.id}/run`), "run again (manual is unlimited)");
  const runs = await expect(200, call("qms.viewer", "GET", `kpi/reports/${rep.id}/runs`), "runs");
  assert.equal(runs.length, 2);
  const res = await fetch(`${API}/kpi/reports/${rep.id}/runs/${run.id}/csv`, { headers: { authorization: `Bearer ${await token("qms.viewer", CO)}` } });
  assert.equal(res.status, 200); assert.match(res.headers.get("content-type"), /^text\/csv; charset=utf-8/);
  assert.match(res.headers.get("content-disposition"), new RegExp(`kpi-report-${day(-1)}\\.csv`));
  const csv = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await res.arrayBuffer());
  assert.ok(csv.startsWith("\uFEFFmetric,value\r\n") && csv.includes("inspection.completed,0"), csv.slice(0, 80));
  await expect(404, call("qms.viewer", "GET", `kpi/reports/${rep.id}/runs/${run.id}/csv`, { company: `${CO}X` }), "other company csv");
  await expect(404, call("qms.viewer", "GET", `kpi/reports/${rep.id}/runs/${crypto.randomUUID()}/csv`), "unknown run");
  await expect(404, call("qms.engineer", "POST", `kpi/reports/${crypto.randomUUID()}/run`), "unknown report");
  await expect(403, call("qms.viewer", "POST", `kpi/reports/${rep.id}/run`), "viewer run");
});

await step("보관 해제: 보관하면 실행 409, 두 번 보관해도 같은 결과", async () => {
  const rep = ok(await create({ ...base, name: "보관 시험" }), "create");
  assert.equal(ok(await call("qms.engineer", "POST", `kpi/reports/${rep.id}/archive`), "archive").status, "ARCHIVED");
  assert.equal(ok(await call("qms.engineer", "POST", `kpi/reports/${rep.id}/archive`), "archive again").status, "ARCHIVED");
  await expect(409, call("qms.engineer", "POST", `kpi/reports/${rep.id}/run`), "run archived");
  await expect(403, call("qms.viewer", "POST", `kpi/reports/${rep.id}/archive`), "viewer archive");
});

await step("정기 발행: DAILY 리포트가 오늘 한 번만 만들어지고, 구독한 채널로 알림이 한 번씩 나간다", async () => {
  ok(await call("qms.engineer", "PUT", "notifications/subscriptions/me", { body: { items: ["SLACK", "TELEGRAM"].map((channel) => ({ eventType: KPI_EVENT, channel, enabled: true })) } }), "subscribe");
  const rep = ok(await create({ name: "일일 추이", report: "TREND", granularity: "WEEK", windowDays: 14, schedule: "DAILY" }), "create daily");
  const runs = await until("scheduled run", async () => { const r = (await call("qms.viewer", "GET", `kpi/reports/${rep.id}/runs`)).body; return r.length ? r : null; });
  assert.equal(runs.length, 1); assert.equal(runs[0].trigger, "SCHEDULED"); assert.match(runs[0].scheduledFor, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(runs[0].fromDate, day(-14)); assert.equal(runs[0].toDate, day(-1));
  const sent = await until("delivered", async () => { const d = (await call("qms.viewer", "GET", `notifications/deliveries?eventType=${KPI_EVENT}`)).body.filter((x) => x.key === `kpireport:${runs[0].id}`); return d.length >= 2 ? d : null; });
  assert.deepEqual(sent.map((d) => d.channel).sort(), ["SLACK", "TELEGRAM"]);
  assert.ok(sent[0].message.includes("일일 추이") && sent[0].message.includes(rep.id));
  await sleep(4000); // 폴링 몇 번 더: 같은 날 다시 만들지 않는다
  assert.equal((await call("qms.viewer", "GET", `kpi/reports/${rep.id}/runs`)).body.length, 1, "no duplicate scheduled run");
  const none = ok(await create({ name: "수동만", report: "DASHBOARD", windowDays: 7, schedule: "NONE" }), "create none");
  await sleep(3000);
  assert.equal((await call("qms.viewer", "GET", `kpi/reports/${none.id}/runs`)).body.length, 0, "NONE is never scheduled");
});

console.log(`kpi report e2e: ${passed}/4 passed`);
