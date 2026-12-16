// KPI CSV 내보내기(DEC-QMS-WEB-057-3): 헤더·BOM·본문·검증·권한을 실 PostgreSQL·OIDC 모드 API에서 검증한다.
// 실행마다 새 회사 코드를 쓰므로 건수가 정확히 맞는다. 실행 방법은 tests/e2e/README.md.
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

const exp = (query, opts = {}) => call(opts.user ?? "qms.viewer", "GET", `kpi/export?${query}`, { company: opts.company ?? CO });
const lines = (r) => r.body.replace("\uFEFF", "").trim().split("\r\n");

await step("대시보드 CSV: 헤더·BOM·CRLF·행", async () => {
  const r = await exp("report=DASHBOARD");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /^text\/csv; charset=utf-8/);
  assert.match(r.headers.get("content-disposition"), /attachment; filename="kpi-dashboard\.csv"/);
  assert.ok(r.body.startsWith("\uFEFF"), "BOM");
  const l = lines(r);
  assert.equal(l[0], "metric,value");
  assert.ok(l.includes("inspection.completed,0") && l.includes("capa.opened,0") && l.includes("nonconformance.bySeverity.MAJOR,0"), l.join("|"));
  assert.ok(l.some((x) => x.startsWith("inspection.fpy,")) && l.some((x) => x === "inspection.fpy,"), "null → empty cell");
});

await step("추이 CSV: 구간 행 + CURRENT·PREVIOUS, 월 구간·format=csv", async () => {
  const r = await exp("report=TREND&granularity=MONTH&format=csv");
  assert.equal(r.status, 200);
  const l = lines(r);
  assert.ok(l[0].startsWith("label,from,to,"), l[0]);
  assert.equal(l.at(-2).split(",")[0], "CURRENT"); assert.equal(l.at(-1).split(",")[0], "PREVIOUS");
  const cols = l[0].split(",").length;
  assert.ok(l.every((x) => x.split(",").length === cols), "all rows same width");
  const w = lines(await exp("report=TREND"));
  assert.ok(w.length >= 5 + 2 + 1, `week rows ${w.length}`);
});

await step("검증·권한: report 필수·값·format·기간 422·검사원 403", async () => {
  await expect(400, exp(""), "report missing");
  await expect(400, exp("report=NOPE"), "bad report");
  await expect(400, exp("report=TREND&format=xlsx"), "xlsx not supported");
  await expect(422, exp("report=DASHBOARD&from=2026-12-31&to=2026-12-01"), "from>to");
  await expect(403, exp("report=DASHBOARD", { user: "qms.inspector" }), "inspector");
});

console.log(`kpi export e2e: ${passed}/3 passed`);
