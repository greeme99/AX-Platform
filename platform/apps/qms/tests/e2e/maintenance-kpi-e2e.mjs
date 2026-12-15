// 설비 보전 KPI(DEC-QMS-WEB-053-4): 기간 검증·권한·MTBF·MTTR·가동률 집계를 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user) => (tokens[user] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=1000`)).json()).access_token);
async function call(user, method, path, { body, version } = {}) {
  const headers = { authorization: `Bearer ${await token(user)}` };
  if (body) headers["content-type"] = "application/json";
  if (version !== undefined) headers["if-match-version"] = String(version);
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, body: type.includes("json") ? await res.json() : null };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const E = "qms.engineer";
const DAY = 86_400_000;
const day = (offset) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const newAsset = async (tag) => ok(await call(E, "POST", "maintenance-assets", { body: { assetNo: `MK-${tag}-${run}`, name: `KPI 대상 ${tag}` } }), "asset");
const bd = (b, op, body, user = E) => call(user, "POST", `maintenance-breakdowns/${b.id}/${op}`, { body, version: b.version });
const kpi = (query, user = "qms.viewer") => call(user, "GET", `maintenance-kpi${query}`);

let a1; let a2;
await step("기간 검증·권한·미등록 설비", async () => {
  await expect(422, kpi(`?from=2026-02-30`), "invalid from");
  await expect(422, kpi(`?from=${day(0)}&to=${day(-5)}`), "from after to");
  await expect(422, kpi(`?from=${day(-400)}&to=${day(0)}`), "period too long");
  await expect(400, kpi(`?assetId=not-a-uuid`), "bad assetId");
  await expect(404, kpi(`?assetId=${crypto.randomUUID()}`), "unknown asset");
  for (const user of ["qms.viewer", "qms.reviewer", "qms.approver", "qms.inspector"]) assert.equal((await kpi("", user)).status, user === "qms.inspector" ? 403 : 200, user);
});

await step("집계: 정지 고장 1건·비정지 고장 1건·무고장 설비", async () => {
  a1 = await newAsset("A"); a2 = await newAsset("B");
  const stop = ok(await call(E, "POST", "maintenance-breakdowns", { body: { assetId: a1.id, symptom: "모터 과열", stopsAsset: true, occurredAt: new Date(Date.now() - 60_000).toISOString() } }), "report stop");
  const minor = ok(await call(E, "POST", "maintenance-breakdowns", { body: { assetId: a1.id, symptom: "경미한 소음", stopsAsset: false } }), "report minor");
  let b = ok(await bd(stop, "start-repair"), "start");
  b = ok(await bd(b, "repaired", { cause: "베어링 마모", action: "교체" }), "repaired");
  const before = ok(await kpi(`?assetId=${a1.id}`), "kpi before verify");
  assert.equal(before.assets[0].failures, 0, "unverified breakdowns are not counted");
  b = ok(await bd(b, "verify", {}, "qms.reviewer"), "verify");
  let m = ok(await bd(minor, "start-repair"), "start minor");
  m = ok(await bd(m, "repaired", { cause: "볼트 풀림", action: "체결" }), "repaired minor");
  ok(await bd(m, "verify", {}, "qms.reviewer"), "verify minor");

  const r = ok(await kpi(`?assetId=${a1.id}`), "kpi a1");
  assert.equal(r.assets.length, 1);
  const k = r.assets[0];
  assert.equal(k.assetNo, a1.assetNo); assert.equal(k.failures, 1); assert.equal(k.nonStopBreakdowns, 1);
  // 설비 등록 직후라 가동 가능 시간이 다운타임보다 짧으면 다운타임은 기간으로 잘린다.
  assert.equal(k.downtimeMinutes, Math.min(b.downtimeMinutes, k.periodMinutes));
  assert.equal(k.mttrMinutes, k.downtimeMinutes);
  assert.equal(k.mtbfMinutes, k.periodMinutes - k.downtimeMinutes);
  assert.ok(k.availabilityPct >= 0 && k.availabilityPct <= 100);
  assert.deepEqual(r.total, { periodMinutes: k.periodMinutes, failures: 1, downtimeMinutes: k.downtimeMinutes, availabilityPct: k.availabilityPct, mtbfMinutes: k.mtbfMinutes, mttrMinutes: k.mttrMinutes });

  const none = ok(await kpi(`?assetId=${a2.id}`), "kpi a2").assets[0];
  assert.equal(none.failures, 0); assert.equal(none.mtbfMinutes, null); assert.equal(none.mttrMinutes, null); assert.equal(none.availabilityPct, none.periodMinutes > 0 ? 100 : null); // 등록 직후면 기간이 0분
});

await step("전체 조회: 두 설비 포함·합계 일치, 기간 밖 고장 제외", async () => {
  const all = ok(await kpi(`?from=${day(-30)}&to=${day(0)}`), "kpi all");
  const mine = all.assets.filter((x) => [a1.assetNo, a2.assetNo].includes(x.assetNo));
  assert.equal(mine.length, 2);
  assert.equal(all.total.failures, all.assets.reduce((n, x) => n + x.failures, 0));
  assert.equal(all.total.downtimeMinutes, all.assets.reduce((n, x) => n + x.downtimeMinutes, 0));
  const past = ok(await kpi(`?assetId=${a1.id}&from=${day(-60)}&to=${day(-30)}`), "kpi past");
  assert.equal(past.assets.length, 0, "asset created after the period is excluded");
  const futureTo = ok(await kpi(`?assetId=${a1.id}&to=${day(10)}`), "future to is clamped");
  assert.ok(new Date(futureTo.to).getTime() <= Date.now());
});

console.log(`maintenance kpi e2e: ${passed}/3 passed`);
