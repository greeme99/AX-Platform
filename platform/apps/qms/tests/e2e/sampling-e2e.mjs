// P3 KS Q ISO 2859-1 샘플링(계획 고정·완료 수량 검증·보통↔까다로운 자동 전환·수월한 수동 전환 통제·검사 주기)을 실 PostgreSQL·OIDC 모드 API로 검증한다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4070/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user) => (tokens[user] ??= (await (await fetch(`${IDP}/__token?user=${user}`)).json()).access_token);

async function call(user, method, path, { body, version, key } = {}) {
  const headers = { authorization: `Bearer ${await token(user)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = key ?? crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text() };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const CODE = `SMP-${run}`;
const productId = crypto.randomUUID();
const characteristics = [{ code: "DIM", name: "치수", valueType: "NUMERIC", required: true, unit: "mm", lowerSpecLimit: "9.5", upperSpecLimit: "10.5" }];
const sampling = { scheme: "ISO2859_1", level: "II", aql: "1.0", everyMinutes: 60, everyUnits: 500 };
let seq = 0;

async function newLot(quantity = "1000") {
  const label = `L${++seq}`;
  const lot = ok(await call("qms.inspector", "POST", "inspection-lots", { body: { inspectionType: "INCOMING", productId, lotNo: `${label}-${run}`, quantity, sourceReference: { sourceSystem: "ERP", referenceType: "GR", referenceId: `GR-${run}-${label}` } } }), `lot ${label}`);
  const started = ok(await call("qms.inspector", "POST", `inspection-lots/${lot.id}/start`, { body: { comment: "시작" }, version: lot.version }), `start ${label}`);
  ok(await call("qms.inspector", "POST", `inspection-lots/${lot.id}/measurements`, { body: { characteristicCode: "DIM", numericValue: "10", measuredAt: new Date().toISOString() }, version: started.version }), `measure ${label}`);
  return { ...started, version: started.version + 1 };
}
const complete = (lot, sampleInspected, nonconformingCount) => call("qms.inspector", "POST", `inspection-lots/${lot.id}/complete`, { body: { sampleInspected, nonconformingCount }, version: lot.version });
const state = async () => ok(await call("qms.viewer", "GET", `sampling-states?specificationCode=${CODE}`), "states")[0];
async function lotRun(nonconforming) {
  const lot = await newLot();
  return ok(await complete(lot, lot.sampling.sampleSize, nonconforming), `complete nc=${nonconforming}`);
}

await step("계획 미리보기: 1000개·II·AQL 1.0 → J 80 Ac2/Re3, 까다로운 80 1/2, AQL 15는 400", async () => {
  const normal = ok(await call("qms.viewer", "GET", "sampling/plan?lotSize=1000&level=II&aql=1.0"), "normal");
  assert.deepEqual([normal.codeLetter, normal.sampleSize, normal.ac, normal.re, normal.fullInspection], ["J", 80, 2, 3, false]);
  const tight = ok(await call("qms.viewer", "GET", "sampling/plan?lotSize=1000&level=II&aql=1.0&severity=TIGHTENED"), "tight");
  assert.deepEqual([tight.sampleSize, tight.ac, tight.re], [80, 1, 2]);
  assert.equal((await call("qms.viewer", "GET", "sampling/plan?lotSize=1000&level=II&aql=15")).status, 400);
  assert.equal((await call("qms.viewer", "GET", "sampling/plan?lotSize=0&level=II&aql=1.0")).status, 400);
});

await step("샘플링 설정 검증(미지원 AQL 400) 후 검사기준 발효, 주기 미검사 → due", async () => {
  const base = { code: CODE, revision: "A", inspectionType: "INCOMING", productId, effectiveFrom: new Date().toISOString(), characteristics };
  assert.equal((await call("qms.engineer", "POST", "inspection-specifications", { body: { ...base, sampling: { ...sampling, aql: "15" } } })).status, 400);
  assert.equal((await call("qms.engineer", "POST", "inspection-specifications", { body: { ...base, sampling: { ...sampling, level: "IV" } } })).status, 400);
  let spec = ok(await call("qms.engineer", "POST", "inspection-specifications", { body: { ...base, sampling } }), "spec");
  assert.deepEqual(spec.sampling, sampling);
  spec = ok(await call("qms.engineer", "POST", `inspection-specifications/${spec.id}/submit`, { body: { comment: "제출" }, version: spec.version }), "submit");
  spec = ok(await call("qms.reviewer", "POST", `inspection-specifications/${spec.id}/review`, { body: { result: "APPROVED", comment: "검토" }, version: spec.version }), "review");
  ok(await call("qms.approver", "POST", `inspection-specifications/${spec.id}/activate`, { body: { comment: "승인" }, version: spec.version }), "activate");
  const s = ok(await call("qms.viewer", "GET", `sampling/schedule?specificationCode=${CODE}`), "schedule");
  assert.deepEqual([s.due, s.dueByTime, s.lastAt], [true, true, null]);
});

await step("Lot 생성 시 계획 고정, 수량 없음 422", async () => {
  const bad = await call("qms.inspector", "POST", "inspection-lots", { body: { inspectionType: "INCOMING", productId, lotNo: `NOQ-${run}`, sourceReference: { sourceSystem: "ERP", referenceType: "GR", referenceId: `GR-${run}-NOQ` } } });
  assert.equal(bad.status, 422);
  const lot = await newLot();
  assert.deepEqual([lot.sampling.severity, lot.sampling.codeLetter, lot.sampling.sampleSize, lot.sampling.ac], ["NORMAL", "J", 80, 2]);
  const s = ok(await call("qms.viewer", "GET", `sampling/schedule?specificationCode=${CODE}&producedSinceLast=499`), "schedule");
  assert.deepEqual([s.dueByTime, s.dueByUnits, s.unitsRemaining], [false, false, 1]);
  assert.equal(ok(await call("qms.viewer", "GET", `sampling/schedule?specificationCode=${CODE}&producedSinceLast=500`), "schedule").due, true);
  // 완료 수량 검증: 누락·n 미달·부적합>검사수·기록 이탈보다 적은 부적합 신고는 422
  assert.equal((await call("qms.inspector", "POST", `inspection-lots/${lot.id}/complete`, { body: {}, version: lot.version })).status, 422);
  assert.equal((await complete(lot, 79, 0)).status, 422);
  assert.equal((await complete(lot, 80, 81)).status, 422);
  const m = ok(await call("qms.inspector", "POST", `inspection-lots/${lot.id}/measurements`, { body: { characteristicCode: "DIM", numericValue: "11", measuredAt: new Date().toISOString() }, version: lot.version }), "outlier");
  assert.ok(m);
  lot.version += 1;
  assert.equal((await complete(lot, 80, 0)).status, 422, "1 out-of-spec measurement recorded");
  // Ac=2: 부적합 2개는 개별 측정이 FAIL이어도 Lot 합격
  const done = ok(await complete(lot, 80, 2), "complete");
  assert.equal(done.decision, "PASS");
  assert.deepEqual([done.sampling.result.accepted, done.sampling.result.switchingApplied, done.sampling.result.severityAfter], [true, true, "NORMAL"]);
});

await step("보통 검사 연속 5 Lot 중 2 Lot 불합격 → 까다로운 자동 전환", async () => {
  const rejected = await lotRun(3);
  assert.equal(rejected.decision, "FAIL");
  assert.equal((await state()).severity, "NORMAL");
  await lotRun(0);
  const second = await lotRun(3);
  assert.equal(second.sampling.result.severityAfter, "TIGHTENED");
  const s = await state();
  assert.equal(s.severity, "TIGHTENED");
  const lot = await newLot();
  assert.deepEqual([lot.sampling.severity, lot.sampling.sampleSize, lot.sampling.ac], ["TIGHTENED", 80, 1]);
  assert.equal(ok(await complete(lot, 80, 2), "tight reject").decision, "FAIL", "Ac 1 under tightened");
});

await step("전환 전 생성 Lot은 전환에 반영하지 않음", async () => {
  // 까다로운 계획으로 만든 Lot을 열어 둔 채 5 Lot 연속 합격으로 보통에 복귀한 뒤 완료한다.
  const pending = await newLot();
  assert.equal(pending.sampling.severity, "TIGHTENED");
  for (let i = 0; i < 5; i++) await lotRun(0);
  assert.equal((await state()).severity, "NORMAL", "5 consecutive accepted under tightened");
  const late = ok(await complete(pending, 80, 0), "late");
  assert.deepEqual([late.sampling.result.switchingApplied, late.sampling.result.severityAfter], [false, "NORMAL"]);
});

await step("수월한 전환은 qms:engineer 수동·점수 30 이상만, 수월한 불합격 1회 → 보통", async () => {
  let s = await state();
  assert.equal((await call("qms.inspector", "POST", `sampling-states/${s.id}/transition`, { body: { to: "REDUCED", reason: "안정" }, version: s.version })).status, 403);
  assert.equal((await call("qms.engineer", "POST", `sampling-states/${s.id}/transition`, { body: { to: "REDUCED", reason: "안정" }, version: s.version })).status, 422, `score ${s.switchingScore} < 30`);
  assert.equal((await call("qms.engineer", "POST", `sampling-states/${s.id}/transition`, { body: { to: "TIGHTENED", reason: "수동" }, version: s.version })).status, 422, "tightening is automatic only");
  assert.equal((await call("qms.engineer", "POST", `sampling-states/${s.id}/transition`, { body: { to: "REDUCED", reason: "안정" }, version: s.version - 1 })).status, 409);
  // AQL 1.0·n 80은 Ac 2라 1단계 엄격 AQL(0.65, Ac 1)에서 합격해야 +3점: 부적합 0~1개 × 10 Lot = 30점
  for (let i = 0; i < 10; i++) await lotRun(i % 2);
  s = await state();
  assert.equal(s.switchingScore, 30);
  s = ok(await call("qms.engineer", "POST", `sampling-states/${s.id}/transition`, { body: { to: "REDUCED", reason: "생산 안정·책임자 승인" }, version: s.version }), "reduced");
  assert.equal(s.severity, "REDUCED");
  const lot = await newLot();
  assert.equal(lot.sampling.severity, "REDUCED");
  assert.ok(lot.sampling.sampleSize < 80, `reduced n ${lot.sampling.sampleSize} < normal 80`);
  ok(await complete(lot, lot.sampling.sampleSize, lot.sampling.re), "reduced reject");
  assert.equal((await state()).severity, "NORMAL");
});

await step("까다로운 누적 불합격 5 Lot → 검사 중지, Lot 생성 409, 중지→까다로운 재개", async () => {
  await lotRun(3);
  await lotRun(3);
  assert.equal((await state()).severity, "TIGHTENED");
  for (let i = 0; i < 5; i++) await lotRun(2);
  let s = await state();
  assert.equal(s.severity, "DISCONTINUED");
  const blocked = await call("qms.inspector", "POST", "inspection-lots", { body: { inspectionType: "INCOMING", productId, lotNo: `STOP-${run}`, quantity: "1000", sourceReference: { sourceSystem: "ERP", referenceType: "GR", referenceId: `GR-${run}-STOP` } } });
  assert.equal(blocked.status, 409);
  s = ok(await call("qms.engineer", "POST", `sampling-states/${s.id}/transition`, { body: { to: "TIGHTENED", reason: "공급자 시정조치 확인" }, version: s.version }), "resume");
  assert.equal(s.severity, "TIGHTENED");
  assert.equal((await newLot()).sampling.severity, "TIGHTENED");
});

console.log(`\nSAMPLING E2E PASS ${passed}`);
