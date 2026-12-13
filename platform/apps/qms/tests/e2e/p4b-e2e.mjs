// P4b 설비·지그·치공구(구분별 게이트, 예방보전 기록·정정 4-eyes, 보전 만료·불량 측정 차단 422, 사용 횟수 한도 초과 차단)를 실 PostgreSQL·OIDC 모드 API로 검증한다. 실행 방법은 tests/e2e/README.md.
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
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)}`); return r.body; };
const detail = (b) => b.detail ?? JSON.stringify(b);
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const productId = crypto.randomUUID();
const DAY = 86_400_000;
const iso = (offset) => new Date(Date.now() + offset).toISOString();
let lot, jig, fixture, production;

// 특성마다 한 번씩 측정해 같은 특성 재측정(정정 규칙)과 섞이지 않게 한다.
let charIndex = 0;
async function measure(equipmentId) {
  const code = `C${++charIndex}`;
  const r = await call("qms.inspector", "POST", `inspection-lots/${lot.id}/measurements`, { body: { characteristicCode: code, numericValue: "1.5", measuredAt: iso(0), equipmentId }, version: lot.version });
  if (r.status < 300) lot.version += 1;
  return r;
}
const equipment = (id) => call("qms.viewer", "GET", `equipment/${id}`).then((r) => ok(r, "get equipment"));

await step("구분별 등록: 계측기는 교정 주기 필수 422, 지그·치공구·생산설비는 교정 없이 등록, 구분 필터", async () => {
  await expect(422, call("qms.engineer", "POST", "equipment", { body: { code: `GX-${run}`, name: "교정 주기 없는 계측기" } }), "gauge without interval");
  await expect(400, call("qms.engineer", "POST", "equipment", { body: { code: `BAD-${run}`, name: "잘못된 구분", equipmentCategory: "ROBOT" } }), "bad category");
  jig = ok(await call("qms.engineer", "POST", "equipment", { body: { code: `JIG-${run}`, name: "SMT 지그", equipmentCategory: "JIG", maintenanceIntervalDays: 30, usageLimit: 3 } }), "jig");
  fixture = ok(await call("qms.engineer", "POST", "equipment", { body: { code: `FX-${run}`, name: "체결 치공구", equipmentCategory: "FIXTURE", maintenanceIntervalDays: 30 } }), "fixture");
  production = ok(await call("qms.engineer", "POST", "equipment", { body: { code: `PR-${run}`, name: "리플로우 오븐", equipmentCategory: "PRODUCTION" } }), "production");
  assert.equal(jig.equipmentCategory, "JIG");
  assert.equal(jig.usageCount, 0);
  assert.equal(production.calibrationResult, null);
  const jigs = ok(await call("qms.viewer", "GET", "equipment?category=JIG"), "filter");
  assert.ok(jigs.some((e) => e.id === jig.id) && jigs.every((e) => e.equipmentCategory === "JIG"), "category filter");

  const characteristics = [...Array.from({ length: 16 }, (_, i) => ({ code: `C${i + 1}`, name: `특성 ${i + 1}`, valueType: "NUMERIC", required: false, lowerSpecLimit: "1", upperSpecLimit: "2" })),
    { code: "G1", name: "계측기 필수 특성", valueType: "NUMERIC", required: false, lowerSpecLimit: "1", upperSpecLimit: "2", gaugeRequired: true }];
  let spec = ok(await call("qms.engineer", "POST", "inspection-specifications", { body: { code: `P4B-${run}`, revision: "A", inspectionType: "INCOMING", productId, effectiveFrom: iso(0), characteristics } }), "spec");
  spec = ok(await call("qms.engineer", "POST", `inspection-specifications/${spec.id}/submit`, { body: { comment: "제출" }, version: spec.version }), "submit");
  spec = ok(await call("qms.reviewer", "POST", `inspection-specifications/${spec.id}/review`, { body: { result: "APPROVED", comment: "검토" }, version: spec.version }), "review");
  ok(await call("qms.approver", "POST", `inspection-specifications/${spec.id}/activate`, { body: { comment: "승인" }, version: spec.version }), "activate");
  const created = ok(await call("qms.inspector", "POST", "inspection-lots", { body: { inspectionType: "INCOMING", productId, lotNo: `P4B-${run}`, quantity: "10", sourceReference: { sourceSystem: "ERP", referenceType: "GR", referenceId: `GR4B-${run}` } } }), "lot");
  lot = ok(await call("qms.inspector", "POST", `inspection-lots/${created.id}/start`, { body: { comment: "시작" }, version: created.version }), "start");
});

await step("보전 주기 없는 생산설비는 교정·보전 없이 측정 허용, 보전 기록 등록은 422", async () => {
  ok(await measure(production.id), "production measure");
  await expect(422, call("qms.engineer", "POST", `equipment/${production.id}/maintenances`, { body: { maintainedAt: iso(-DAY), result: "PASS" } }), "no interval");
  assert.equal((await equipment(production.id)).usageCount, 1);
});

await step("보전 게이트: 미점검 422, 만료 422, 현재 유효 보전보다 이른 새 기록 422, 재점검 후 허용", async () => {
  assert.match(detail(await expect(422, measure(jig.id), "no maintenance")), /no maintenance record/);
  await expect(403, call("qms.inspector", "POST", `equipment/${jig.id}/maintenances`, { body: { maintainedAt: iso(-DAY), result: "PASS" } }), "inspector");
  await expect(422, call("qms.engineer", "POST", `equipment/${jig.id}/maintenances`, { body: { maintainedAt: iso(DAY), result: "PASS" } }), "future");
  const old = ok(await call("qms.engineer", "POST", `equipment/${jig.id}/maintenances`, { body: { maintainedAt: iso(-40 * DAY), result: "PASS", note: "정기 점검" } }), "old pass");
  assert.equal(new Date(old.dueAt).getTime(), new Date(old.maintainedAt).getTime() + 30 * DAY, "due = maintainedAt + interval");
  assert.match(detail(await expect(422, measure(jig.id), "overdue")), /maintenance is overdue/);
  await expect(422, call("qms.engineer", "POST", `equipment/${jig.id}/maintenances`, { body: { maintainedAt: iso(-50 * DAY), result: "PASS" } }), "earlier than effective");
  ok(await call("qms.engineer", "POST", `equipment/${jig.id}/maintenances`, { body: { maintainedAt: iso(-DAY), result: "PASS" } }), "fresh pass");
  ok(await measure(jig.id), "measure after maintenance");
  const eq = await equipment(jig.id);
  assert.equal(eq.maintenanceResult, "PASS");
  assert.equal(eq.maintenances.length, 2);
});

await step("수명 한도: 사용 3회 도달 후 측정 422, 차단된 시도는 사용 횟수에 포함되지 않음", async () => {
  ok(await measure(jig.id), "use 2");
  ok(await measure(jig.id), "use 3");
  assert.match(detail(await expect(422, measure(jig.id), "limit")), /usage limit/);
  assert.equal((await equipment(jig.id)).usageCount, 3, "rejected attempt not counted");
  // 한도를 늘리면(수명 연장 승인) 다시 사용 가능.
  let eq = await equipment(jig.id);
  eq = ok(await call("qms.engineer", "PATCH", `equipment/${jig.id}`, { body: { usageLimit: 4 }, version: eq.version }), "raise limit");
  ok(await measure(jig.id), "use 4 after raise");
  assert.equal((await equipment(jig.id)).usageCount, 4);
});

await step("보전 불량 즉시 차단, 불량→양호 정정은 다른 엔지니어만(같은 사람 403), 재정정 409", async () => {
  const fail = ok(await call("qms.engineer", "POST", `equipment/${fixture.id}/maintenances`, { body: { maintainedAt: iso(-DAY), result: "FAIL", note: "클램프 마모" } }), "fail");
  assert.equal(fail.dueAt, null);
  await expect(422, call("qms.engineer", "POST", `equipment/${fixture.id}/maintenances`, { body: { maintainedAt: iso(-DAY), result: "FAIL", dueAt: iso(10 * DAY) } }), "fail with due");
  assert.match(detail(await expect(422, measure(fixture.id), "failed")), /failed its last maintenance/);
  await expect(422, call("qms.engineer", "POST", `equipment/${fixture.id}/maintenances`, { body: { maintainedAt: iso(-DAY), result: "PASS", correctsRecordId: fail.id } }), "correction without reason");
  await expect(403, call("qms.engineer", "POST", `equipment/${fixture.id}/maintenances`, { body: { maintainedAt: iso(-DAY), result: "PASS", correctsRecordId: fail.id, correctionReason: "판정 오기" } }), "same engineer");
  ok(await call("qms.lineengineer", "POST", `equipment/${fixture.id}/maintenances`, { body: { maintainedAt: iso(-DAY), result: "PASS", correctsRecordId: fail.id, correctionReason: "판정 오기(재확인)" } }), "other engineer");
  await expect(409, call("qms.lineengineer", "POST", `equipment/${fixture.id}/maintenances`, { body: { maintainedAt: iso(-DAY), result: "PASS", correctsRecordId: fail.id, correctionReason: "중복" } }), "re-correct");
  ok(await measure(fixture.id), "measure after correction");
  const eq = await equipment(fixture.id);
  assert.equal(eq.maintenanceResult, "PASS");
  assert.equal(eq.maintenances.filter((m) => m.correctsRecordId === fail.id).length, 1, "lineage kept");
});

await step("리뷰 보강: 계측기 필수 특성에 지그 422, 지그 교정 등록 422, 한도 < 사용 횟수 422, 설비 승계 정정은 미집계, 보전 정정 순서·만료일 상한 422", async () => {
  const gauge = ok(await call("qms.engineer", "POST", "equipment", { body: { code: `GA-${run}`, name: "마이크로미터", calibrationIntervalDays: 365 } }), "gauge");
  ok(await call("qms.engineer", "POST", `equipment/${gauge.id}/calibrations`, { body: { calibratedAt: iso(-DAY), result: "PASS" } }), "calibrate gauge");
  await expect(422, call("qms.engineer", "POST", `equipment/${jig.id}/calibrations`, { body: { calibratedAt: iso(-DAY), result: "PASS" } }), "calibrate jig");
  let eq = await equipment(jig.id);
  await expect(422, call("qms.engineer", "PATCH", `equipment/${jig.id}`, { body: { usageLimit: 2 }, version: eq.version }), "limit below count");
  await expect(422, call("qms.engineer", "PATCH", `equipment/${jig.id}`, { body: { calibrationIntervalDays: 30 }, version: eq.version }), "calibration interval on jig");
  eq = ok(await call("qms.engineer", "PATCH", `equipment/${jig.id}`, { body: { usageLimit: 6 }, version: eq.version }), "raise to 6");
  // 계측기 필수 특성(G1)은 GAUGE만. 지그는 교정 게이트를 우회하지 못한다.
  const g1 = (equipmentId) => call("qms.inspector", "POST", `inspection-lots/${lot.id}/measurements`, { body: { characteristicCode: "G1", numericValue: "1.5", measuredAt: iso(0), equipmentId }, version: lot.version });
  assert.match(detail(await expect(422, g1(jig.id), "jig on gauge-required")), /not a calibrated gauge/);
  ok(await g1(gauge.id), "gauge on gauge-required"); lot.version += 1;
  // 원측정 설비를 이어받은 정정은 사용 횟수를 늘리지 않는다.
  const original = ok(await measure(jig.id), "use 5");
  assert.equal((await equipment(jig.id)).usageCount, 5);
  ok(await call("qms.inspector", "POST", `inspection-lots/${lot.id}/measurements`, { body: { characteristicCode: original.characteristicCode, numericValue: "1.6", measuredAt: iso(0), correctsMeasurementId: original.id, correctionReason: "입력 오기" }, version: lot.version }), "inherited correction"); lot.version += 1;
  assert.equal((await equipment(jig.id)).usageCount, 5, "inherited correction not counted");
  // 보전 정정은 다른 기록을 앞지르지 못한다(뒤의 FAIL을 덮는 경로 차단). 명시 만료일은 점검일 + 주기 + 1일까지.
  const fx2 = ok(await call("qms.engineer", "POST", "equipment", { body: { code: `FX2-${run}`, name: "검사 치공구", equipmentCategory: "FIXTURE", maintenanceIntervalDays: 30 } }), "fx2");
  await expect(422, call("qms.engineer", "POST", `equipment/${fx2.id}/maintenances`, { body: { maintainedAt: iso(-10 * DAY), result: "PASS", dueAt: iso(30 * DAY) } }), "due beyond interval");
  const pass = ok(await call("qms.engineer", "POST", `equipment/${fx2.id}/maintenances`, { body: { maintainedAt: iso(-10 * DAY), result: "PASS" } }), "fx2 pass");
  ok(await call("qms.lineengineer", "POST", `equipment/${fx2.id}/maintenances`, { body: { maintainedAt: iso(-2 * DAY), result: "FAIL" } }), "fx2 fail");
  await expect(422, call("qms.engineer", "POST", `equipment/${fx2.id}/maintenances`, { body: { maintainedAt: iso(-DAY), result: "PASS", correctsRecordId: pass.id, correctionReason: "날짜 오기" } }), "correction overtakes fail");
  assert.equal((await equipment(fx2.id)).maintenanceResult, "FAIL");
});

await step("사용 중지·폐기 설비는 보전과 무관하게 차단, 폐기 설비 보전 등록 422", async () => {
  let eq = await equipment(fixture.id);
  eq = ok(await call("qms.engineer", "PATCH", `equipment/${fixture.id}`, { body: { status: "RETIRED", reason: "수명 종료 폐기" }, version: eq.version }), "retire");
  assert.match(detail(await expect(422, measure(fixture.id), "retired measure")), /RETIRED/);
  await expect(422, call("qms.engineer", "POST", `equipment/${fixture.id}/maintenances`, { body: { maintainedAt: iso(-60_000), result: "PASS" } }), "retired maintain");
});

console.log(`\nP4B E2E PASS ${passed}`);
