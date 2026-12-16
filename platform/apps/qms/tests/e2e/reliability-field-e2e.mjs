// 신뢰성 현장 고장 기록(DEC-QMS-WEB-055-1): 입력·참조 검증, 미래 시각 422, 권한, 목록 필터를 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
// productId가 PLM 검증을 타므로 Mock PLM 연계 API(4071)에서 돌린다: QMS_API=http://127.0.0.1:4071/api/v1
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user) => (tokens[user] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=1000`)).json()).access_token);
async function call(user, method, path, { body } = {}) {
  const headers = { authorization: `Bearer ${await token(user)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text() };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const PRODUCT = "0190f5f8-7c20-7000-8000-00000000a001"; // Mock PLM 활성 제품 PCB-A100
const E = "qms.engineer";
const CODE = `FF-${run}`;
const SN = (n) => `SN-${run}-${n}`;
const post = (body, user = E) => call(user, "POST", "reliability/field-failures", { body });
const base = { productId: PRODUCT, failedAt: "2026-11-01T00:00:00Z", operatingHours: 1200 };

let ncr;
await step("등록: 필수·형식·참조 검증과 권한", async () => {
  ok(await call(E, "POST", "defect-catalog", { body: { kind: "DEFECT", code: CODE, name: "현장 커패시터 파손" } }), "catalog");
  ncr = ok(await call(E, "POST", "nonconformances", { body: { sourceType: "PROCESS", severity: "MAJOR", description: `현장 ${run}`, affectedReference: { sourceSystem: "FIELD", referenceType: "SERIAL", referenceId: SN(1) } } }), "ncr");
  for (const [label, patch] of [["no serial", { serialNo: undefined }], ["bad serial", { serialNo: "!!" }], ["negative hours", { operatingHours: -1 }], ["huge hours", { operatingHours: 10_000_001 }], ["fraction hours", { operatingHours: 1.5 }], ["bad date", { failedAt: "yesterday" }], ["repair too big", { repairMinutes: 525_601 }], ["bad ncr uuid", { ncrId: "x" }]])
    await expect(400, post({ ...base, serialNo: SN(1), ...patch }), label);
  await expect(422, post({ ...base, serialNo: SN(1), failedAt: new Date(Date.now() + 3_600_000).toISOString() }), "future failedAt");
  await expect(422, post({ ...base, serialNo: SN(1), productId: crypto.randomUUID() }), "unknown product");
  await expect(422, post({ ...base, serialNo: SN(1), defectCode: `NOPE-${run}` }), "unknown defect code");
  await expect(422, post({ ...base, serialNo: SN(1), ncrId: crypto.randomUUID() }), "unknown ncr");
  await expect(422, post({ ...base, serialNo: SN(1), complaintId: crypto.randomUUID() }), "unknown complaint");
  for (const user of ["qms.viewer", "qms.reviewer", "qms.approver", "qms.inspector"]) await expect(403, post({ ...base, serialNo: SN(1) }, user), `${user} cannot create`);
  const r = ok(await post({ ...base, serialNo: SN(1), repairMinutes: 90, defectCode: CODE, ncrId: ncr.id, note: "현장 회수" }), "create");
  assert.equal(r.serialNo, SN(1)); assert.equal(r.operatingHours, 1200); assert.equal(r.repairMinutes, 90); assert.equal(r.createdBy, "sub-qms.engineer"); assert.equal(r.ncrId, ncr.id);
});

await step("목록: 제품·시리얼·기간 필터, 최신순, 열람 권한", async () => {
  ok(await post({ ...base, serialNo: SN(2), failedAt: "2026-11-10T00:00:00Z", operatingHours: 3000 }), "create 2");
  ok(await post({ ...base, serialNo: SN(2), failedAt: "2026-12-01T12:00:00Z", operatingHours: 4100 }), "create 3 (same serial, repeat failure)");
  const all = ok(await call("qms.viewer", "GET", `reliability/field-failures?productId=${PRODUCT}&from=2026-11-01&to=2026-12-01`), "list period");
  const mine = all.filter((x) => x.serialNo.startsWith(`SN-${run}`));
  assert.equal(mine.length, 3, "SN1 (11-01), SN2 (11-10, 12-01T12:00 inside the to-day)");
  const bySerial = ok(await call("qms.viewer", "GET", `reliability/field-failures?serialNo=${SN(2)}`), "list serial");
  assert.deepEqual(bySerial.map((x) => x.operatingHours), [4100, 3000], "failedAt desc");
  const narrow = ok(await call("qms.viewer", "GET", `reliability/field-failures?serialNo=${SN(2)}&to=2026-11-30`), "list narrow");
  assert.equal(narrow.length, 1);
  assert.equal(ok(await call("qms.inspector", "GET", `reliability/field-failures?serialNo=${SN(1)}`), "inspector read").length, 1);
  await expect(400, call("qms.viewer", "GET", "reliability/field-failures?productId=x"), "bad productId");
  await expect(400, call("qms.viewer", "GET", "reliability/field-failures?from=bad"), "bad from");
});

await step("통계: MTBF·고장률·FIT·MTTR·코드별 건수, 0건·입력 검증·권한", async () => {
  // 실행마다 겹치지 않는 과거 하루를 골라 그날 고장만 센다.
  const day = new Date(Date.UTC(2000, 0, 1) + (Date.now() % 9000) * 86_400_000).toISOString().slice(0, 10);
  const at = (h) => `${day}T${String(h).padStart(2, "0")}:00:00Z`;
  const q = (extra = "") => `reliability/field-failures/stats?productId=${PRODUCT}&from=${day}&to=${day}&totalOperatingHours=${extra || 8000}`;
  const empty = ok(await call("qms.viewer", "GET", q()), "stats empty");
  assert.equal(empty.failureCount, 0); assert.equal(empty.mtbfHours, null); assert.equal(empty.mttrHours, null); assert.equal(empty.fit, 0);
  ok(await post({ ...base, serialNo: SN(3), failedAt: at(1), repairMinutes: 60, defectCode: CODE }), "f1");
  ok(await post({ ...base, serialNo: SN(4), failedAt: at(2), repairMinutes: 120, defectCode: CODE }), "f2");
  ok(await post({ ...base, serialNo: SN(5), failedAt: at(3) }), "f3 no repair, no code");
  ok(await post({ ...base, serialNo: SN(6), failedAt: at(4), repairMinutes: 30 }), "f4");
  const st = ok(await call("qms.viewer", "GET", q()), "stats");
  assert.equal(st.failureCount, 4); assert.equal(st.mtbfHours, 2000); assert.equal(st.failureRatePerHour, 0.0005); assert.equal(st.fit, 500000);
  assert.equal(st.repairSamples, 3); assert.equal(st.mttrHours, 1.17);
  assert.deepEqual(st.byDefectCode, [{ defectCode: CODE, count: 2 }, { defectCode: null, count: 2 }]);
  assert.equal(st.totalOperatingHours, 8000);
  const wide = ok(await call("qms.inspector", "GET", q(40000)), "inspector reads");
  assert.equal(wide.mtbfHours, 10000);
  for (const bad of ["0", "1000000001", "1.5", "abc"]) await expect(400, call("qms.viewer", "GET", q(bad)), `hours ${bad}`);
  await expect(400, call("qms.viewer", "GET", `reliability/field-failures/stats?totalOperatingHours=100`), "productId required");
  await expect(400, call("qms.viewer", "GET", `reliability/field-failures/stats?productId=${PRODUCT}`), "hours required");
});

await step("와이블: β·η·B10 계산, 3건 미만·입력 검증·권한", async () => {
  const day = new Date(Date.UTC(2000, 0, 1) + (Date.now() % 9000) * 86_400_000).toISOString().slice(0, 10);
  const W = (extra = "") => `reliability/field-failures/weibull?productId=${PRODUCT}&from=${day}&to=${day}${extra}`;
  await expect(422, call("qms.viewer", "GET", W()), "no failures");
  const n = 6;
  const hours = Array.from({ length: n }, (_, i) => Math.round(1000 * (-Math.log(1 - (i + 0.7) / (n + 0.4))) ** 0.5));
  for (const [i, h] of hours.slice(0, 2).entries()) ok(await post({ ...base, serialNo: SN(10 + i), failedAt: `${day}T0${i}:00:00Z`, operatingHours: h }), `w${i}`);
  await expect(422, call("qms.viewer", "GET", W()), "two failures");
  for (const [i, h] of hours.slice(2).entries()) ok(await post({ ...base, serialNo: SN(20 + i), failedAt: `${day}T1${i}:00:00Z`, operatingHours: h }), `w${i + 2}`);
  ok(await post({ ...base, serialNo: SN(30), failedAt: `${day}T20:00:00Z`, operatingHours: 0 }), "zero hours");
  const w = ok(await call("qms.viewer", "GET", W()), "weibull");
  assert.equal(w.failureCount, 7); assert.equal(w.excludedZeroHours, 1); assert.equal(w.sampleSize, 6);
  assert.ok(Math.abs(w.beta - 2) < 0.15, `beta ${w.beta}`); assert.ok(Math.abs(w.etaHours - 1000) < 60, `eta ${w.etaHours}`);
  assert.ok(w.rSquared > 0.99); assert.equal(w.phase, "WEAROUT");
  assert.ok(Math.abs(w.b10Hours - 325) < 40, `b10 ${w.b10Hours}`);
  assert.equal(ok(await call("qms.inspector", "GET", W()), "inspector reads").sampleSize, 6);
  await expect(400, call("qms.viewer", "GET", "reliability/field-failures/weibull"), "productId required");
  await expect(400, call("qms.viewer", "GET", W("&from=bad")), "bad from");
});

console.log(`reliability field e2e: ${passed}/4 passed`);
