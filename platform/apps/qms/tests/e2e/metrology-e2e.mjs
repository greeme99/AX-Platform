// P4 계측기·교정·MSA(미교정·만료·불합격·사용중지 측정 차단 422, gaugeRequired, 교정 정정 계보, 불합격 영향 범위, Type 1·Gage R&R)를 실 PostgreSQL·OIDC 모드 API로 검증한다. 실행 방법은 tests/e2e/README.md.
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
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const productId = crypto.randomUUID();
const DAY = 86_400_000;
const iso = (offset) => new Date(Date.now() + offset).toISOString();
let g1, g2, lot, failRecord;

async function measure(code, value, equipmentId) {
  const r = await call("qms.inspector", "POST", `inspection-lots/${lot.id}/measurements`, { body: { characteristicCode: code, numericValue: value, measuredAt: iso(0), equipmentId }, version: lot.version });
  if (r.status < 300) lot.version += 1;
  return r;
}

await step("계측기 등록: 권한 403·코드 형식 400·중복 409, 교정 전 측정 422", async () => {
  const body = { code: `G1-${run}`, name: "디지털 캘리퍼", equipmentType: "CALIPER", location: "수입검사실", resolution: "0.01", calibrationIntervalDays: 365 };
  await expect(403, call("qms.inspector", "POST", "equipment", { body }), "inspector");
  await expect(400, call("qms.engineer", "POST", "equipment", { body: { ...body, code: "bad code" } }), "code");
  g1 = ok(await call("qms.engineer", "POST", "equipment", { body }), "g1");
  await expect(409, call("qms.engineer", "POST", "equipment", { body }), "dup");
  g2 = ok(await call("qms.engineer", "POST", "equipment", { body: { ...body, code: `G2-${run}`, name: "마이크로미터", resolution: "0.001" } }), "g2");
  assert.equal(g1.calibrationResult, null);

  const characteristics = [{ code: "DIM", name: "치수", valueType: "NUMERIC", required: true, unit: "mm", lowerSpecLimit: "9.5", upperSpecLimit: "10.5", gaugeRequired: true }, { code: "LEN", name: "길이", valueType: "NUMERIC", required: false, lowerSpecLimit: "1", upperSpecLimit: "2" }];
  let spec = ok(await call("qms.engineer", "POST", "inspection-specifications", { body: { code: `MET-${run}`, revision: "A", inspectionType: "INCOMING", productId, effectiveFrom: iso(0), characteristics } }), "spec");
  assert.equal(spec.characteristics[0].gaugeRequired, true);
  spec = ok(await call("qms.engineer", "POST", `inspection-specifications/${spec.id}/submit`, { body: { comment: "제출" }, version: spec.version }), "submit");
  spec = ok(await call("qms.reviewer", "POST", `inspection-specifications/${spec.id}/review`, { body: { result: "APPROVED", comment: "검토" }, version: spec.version }), "review");
  ok(await call("qms.approver", "POST", `inspection-specifications/${spec.id}/activate`, { body: { comment: "승인" }, version: spec.version }), "activate");
  const created = ok(await call("qms.inspector", "POST", "inspection-lots", { body: { inspectionType: "INCOMING", productId, lotNo: `M-${run}`, quantity: "10", sourceReference: { sourceSystem: "ERP", referenceType: "GR", referenceId: `GR-${run}` } } }), "lot");
  lot = ok(await call("qms.inspector", "POST", `inspection-lots/${created.id}/start`, { body: { comment: "시작" }, version: created.version }), "start");

  const r = await expect(422, measure("DIM", "10", g1.id), "uncalibrated");
  assert.match(r.detail ?? JSON.stringify(r), /no calibration/);
});

await step("교정 등록(미래·만료일 역전·주기 초과 만료일·현재 유효 교정보다 이른 새 기록 422) 후 측정 허용, gaugeRequired 특성은 계측기 없이 422", async () => {
  await expect(422, call("qms.engineer", "POST", `equipment/${g1.id}/calibrations`, { body: { calibratedAt: iso(DAY), result: "PASS" } }), "future");
  await expect(422, call("qms.engineer", "POST", `equipment/${g1.id}/calibrations`, { body: { calibratedAt: iso(-DAY), result: "PASS", dueAt: iso(-2 * DAY) } }), "due before calibration");
  await expect(422, call("qms.engineer", "POST", `equipment/${g1.id}/calibrations`, { body: { calibratedAt: iso(-DAY), result: "PASS", dueAt: iso(400 * DAY) } }), "due beyond interval");
  await expect(400, call("qms.engineer", "POST", `equipment/${g1.id}/calibrations`, { body: { calibratedAt: iso(-DAY), result: "PASS", note: null } }), "null field");
  await expect(403, call("qms.inspector", "POST", `equipment/${g1.id}/calibrations`, { body: { calibratedAt: iso(-DAY), result: "PASS" } }), "inspector");
  const cal = ok(await call("qms.engineer", "POST", `equipment/${g1.id}/calibrations`, { body: { calibratedAt: iso(-DAY), result: "PASS", certificateReference: { sourceSystem: "KOLAS", referenceType: "CERT", referenceId: `C-${run}` } } }), "calibrate");
  assert.equal(cal.impact, null);
  await expect(422, call("qms.engineer", "POST", `equipment/${g1.id}/calibrations`, { body: { calibratedAt: iso(-2 * DAY), result: "FAIL" } }), "backdated new record");
  const detail = ok(await call("qms.viewer", "GET", `equipment/${g1.id}`), "detail");
  assert.equal(detail.calibrationResult, "PASS");
  assert.ok(Math.abs(new Date(detail.calibrationDueAt).getTime() - (new Date(cal.calibratedAt).getTime() + 365 * DAY)) < 1000);
  await expect(422, measure("DIM", "10"), "gauge required");
  const m = ok(await measure("DIM", "10.01", g1.id), "measure with g1");
  assert.equal(m.equipmentId, g1.id);
  ok(await measure("LEN", "1.5"), "optional gauge");
});

await step("교정 만료·사용중지 계측기 측정 422, 상태 변경은 사유 필수", async () => {
  ok(await call("qms.engineer", "POST", `equipment/${g2.id}/calibrations`, { body: { calibratedAt: iso(-10 * DAY), result: "PASS", dueAt: iso(-DAY) } }), "expired cal");
  const r = await expect(422, measure("DIM", "10", g2.id), "overdue");
  assert.match(r.detail ?? JSON.stringify(r), /overdue/);
  ok(await call("qms.engineer", "POST", `equipment/${g2.id}/calibrations`, { body: { calibratedAt: iso(-60_000), result: "ADJUSTED" } }), "recalibrate");
  ok(await measure("DIM", "10.02", g2.id), "measure with g2");
  let eq = ok(await call("qms.viewer", "GET", `equipment/${g2.id}`), "g2");
  await expect(422, call("qms.engineer", "PATCH", `equipment/${g2.id}`, { body: { status: "OUT_OF_SERVICE" }, version: eq.version }), "no reason");
  await expect(409, call("qms.engineer", "PATCH", `equipment/${g2.id}`, { body: { status: "OUT_OF_SERVICE", reason: "낙하" }, version: eq.version - 1 }), "stale");
  eq = ok(await call("qms.engineer", "PATCH", `equipment/${g2.id}`, { body: { status: "OUT_OF_SERVICE", reason: "낙하 충격 점검" }, version: eq.version }), "out of service");
  await expect(422, measure("DIM", "10", g2.id), "out of service");
  const due = ok(await call("qms.viewer", "GET", "equipment?dueWithinDays=400"), "due list");
  assert.ok(due.some((e) => e.id === g1.id) && !due.some((e) => e.id === g2.id), "due list is ACTIVE only by default");
});

await step("불합격 교정 → 측정 차단 + 직전 합격 이후 측정 영향 범위", async () => {
  const fail = ok(await call("qms.engineer", "POST", `equipment/${g1.id}/calibrations`, { body: { calibratedAt: iso(-60_000), result: "FAIL", note: "외측 조 마모" } }), "fail");
  failRecord = fail;
  assert.equal(fail.dueAt, null);
  assert.ok(fail.impact.measurementCount >= 1);
  assert.ok(fail.impact.inspectionLotIds.includes(lot.id));
  await expect(422, measure("DIM", "10", g1.id), "failed gauge");
  const detail = ok(await call("qms.viewer", "GET", `equipment/${g1.id}`), "detail");
  assert.equal(detail.calibrationResult, "FAIL");
  assert.equal(detail.impact.measurementCount, fail.impact.measurementCount);
});

await step("교정 정정 계보: 원기록 보존, 불합격→합격 자기 정정 403(4-eyes), 재정정 409, 다른 계측기 기록 422, 정정 후 사용 재개", async () => {
  await expect(422, call("qms.engineer", "POST", `equipment/${g1.id}/calibrations`, { body: { calibratedAt: iso(-60_000), result: "PASS", correctsRecordId: failRecord.id } }), "no reason");
  const g2detail = ok(await call("qms.viewer", "GET", `equipment/${g2.id}`), "g2");
  await expect(422, call("qms.engineer", "POST", `equipment/${g1.id}/calibrations`, { body: { calibratedAt: iso(-60_000), result: "PASS", correctsRecordId: g2detail.calibrations[0].id, correctionReason: "x" } }), "cross equipment");
  const correction = { calibratedAt: iso(-60_000), result: "PASS", correctsRecordId: failRecord.id, correctionReason: "다른 캘리퍼 성적서를 잘못 입력" };
  await expect(403, call("qms.engineer", "POST", `equipment/${g1.id}/calibrations`, { body: correction }), "self correction FAIL→PASS");
  const fix = ok(await call("qms.lineengineer", "POST", `equipment/${g1.id}/calibrations`, { body: correction }), "correct by another engineer");
  assert.equal(fix.impact, null);
  await expect(409, call("qms.engineer", "POST", `equipment/${g1.id}/calibrations`, { body: { calibratedAt: iso(-60_000), result: "PASS", correctsRecordId: failRecord.id, correctionReason: "again" } }), "double correction");
  const detail = ok(await call("qms.viewer", "GET", `equipment/${g1.id}`), "detail");
  assert.equal(detail.calibrationResult, "PASS");
  assert.ok(detail.calibrations.some((c) => c.id === failRecord.id), "original kept");
  ok(await measure("DIM", "9.99", g1.id), "usable again");
});

await step("재교정 합격 뒤에도 지난 불합격 영향 범위 유지, 정정으로 불합격 앞질러 덮기 422, 정정 측정은 원계측기 승계", async () => {
  const g3 = ok(await call("qms.engineer", "POST", "equipment", { body: { code: `G3-${run}`, name: "깊이 게이지", calibrationIntervalDays: 180 } }), "g3");
  const first = ok(await call("qms.engineer", "POST", `equipment/${g3.id}/calibrations`, { body: { calibratedAt: iso(-2 * DAY), result: "PASS" } }), "pass");
  const m = ok(await measure("LEN", "1.4", g3.id), "measure with g3");
  const fix = ok(await measure("LEN", "1.45"), "measure");
  const corr = await call("qms.inspector", "POST", `inspection-lots/${lot.id}/measurements`, { body: { characteristicCode: "LEN", numericValue: "1.41", measuredAt: iso(0), correctsMeasurementId: m.id, correctionReason: "오기" }, version: lot.version });
  assert.equal(corr.status, 201, JSON.stringify(corr.body)); lot.version += 1;
  assert.equal(corr.body.equipmentId, g3.id, "correction inherits gauge");
  assert.equal(fix.equipmentId, null);
  const failed = ok(await call("qms.engineer", "POST", `equipment/${g3.id}/calibrations`, { body: { calibratedAt: iso(0), result: "FAIL" } }), "fail");
  assert.equal(failed.impact.measurementCount, 2, "original and its correction");
  await expect(422, call("qms.lineengineer", "POST", `equipment/${g3.id}/calibrations`, { body: { calibratedAt: iso(0), result: "PASS", correctsRecordId: first.id, correctionReason: "날짜 오기" } }), "correction jumps over FAIL");
  ok(await call("qms.engineer", "POST", `equipment/${g3.id}/calibrations`, { body: { calibratedAt: iso(0), result: "PASS", note: "수리 후 재교정" } }), "recalibrate");
  const detail = ok(await call("qms.viewer", "GET", `equipment/${g3.id}`), "detail");
  assert.equal(detail.impact, null);
  assert.equal(detail.failureImpacts.length, 1);
  assert.equal(detail.failureImpacts[0].recordId, failed.id);
  assert.equal(detail.failureImpacts[0].measurementCount, 2);
  assert.ok(detail.failureImpacts[0].inspectionLotIds.includes(lot.id));
});

await step("MSA Type 1 CAPABLE·표본 부족·공차 0 400, Gage R&R AIAG 예제 %GRR 27.86·ndc 4·불균형 422", async () => {
  const values = Array.from({ length: 26 }, (_, i) => (i % 2 ? 10.02 : 10.0));
  await expect(403, call("qms.inspector", "POST", "msa-studies", { body: { studyType: "TYPE1", equipmentId: g1.id, tolerance: 1, reference: 10, values } }), "inspector");
  await expect(400, call("qms.engineer", "POST", "msa-studies", { body: { studyType: "TYPE1", equipmentId: g1.id, tolerance: 1, reference: 10, values: values.slice(0, 20) } }), "n < 25");
  await expect(400, call("qms.engineer", "POST", "msa-studies", { body: { studyType: "TYPE1", equipmentId: g1.id, tolerance: 0, reference: 10, values } }), "tolerance 0");
  const t1 = ok(await call("qms.engineer", "POST", "msa-studies", { body: { studyType: "TYPE1", equipmentId: g1.id, characteristicCode: "DIM", tolerance: 1, reference: 10, values } }), "type1");
  assert.equal(t1.verdict, "CAPABLE");
  assert.equal(t1.result.cg, 3.2686);
  const A = [[0.29, -0.56, 1.34, 0.47, -0.80, 0.02, 0.59, -0.31, 2.26, -1.36], [0.41, -0.68, 1.17, 0.50, -0.92, -0.11, 0.75, -0.20, 1.99, -1.25], [0.64, -0.58, 1.27, 0.64, -0.84, -0.21, 0.66, -0.17, 2.01, -1.31]];
  const B = [[0.08, -0.47, 1.19, 0.01, -0.56, -0.20, 0.47, -0.63, 1.80, -1.68], [0.25, -1.22, 0.94, 1.03, -1.20, 0.22, 0.55, 0.08, 2.12, -1.62], [0.07, -0.68, 1.34, 0.20, -1.28, 0.06, 0.83, -0.34, 2.19, -1.50]];
  const C = [[0.04, -1.38, 0.88, 0.14, -1.46, -0.29, 0.02, -0.46, 1.77, -1.49], [-0.11, -1.13, 1.09, 0.20, -1.07, -0.67, 0.01, -0.56, 1.45, -1.77], [-0.15, -0.96, 0.67, 0.11, -1.45, -0.49, 0.21, -0.49, 1.87, -2.16]];
  const observations = Object.entries({ A, B, C }).flatMap(([operator, trials]) => trials.flatMap((row) => row.map((value, j) => ({ part: `P${j + 1}`, operator, value }))));
  await expect(422, call("qms.engineer", "POST", "msa-studies", { body: { studyType: "GRR", equipmentId: g1.id, observations: observations.slice(1) } }), "unbalanced");
  const grr = ok(await call("qms.engineer", "POST", "msa-studies", { body: { studyType: "GRR", equipmentId: g1.id, characteristicCode: "DIM", observations } }), "grr");
  assert.deepEqual([grr.verdict, grr.result.ndc, grr.result.components.grr.studyVarPct], ["CONDITIONAL", 4, 27.86]);
  const list = ok(await call("qms.viewer", "GET", `msa-studies?equipmentId=${g1.id}`), "list");
  assert.deepEqual(list.map((s) => s.studyType).sort(), ["GRR", "TYPE1"]);
  assert.equal(list[0].input, undefined, "summary omits input");
  assert.equal(ok(await call("qms.viewer", "GET", `msa-studies/${grr.id}`), "get").input.observations.length, 90);
});

await step("폐기(RETIRED) 계측기는 변경·교정·연구 422", async () => {
  let eq = ok(await call("qms.viewer", "GET", `equipment/${g2.id}`), "g2");
  eq = ok(await call("qms.engineer", "PATCH", `equipment/${g2.id}`, { body: { status: "RETIRED", reason: "수리 불가 폐기" }, version: eq.version }), "retire");
  await expect(422, call("qms.engineer", "PATCH", `equipment/${g2.id}`, { body: { location: "창고" }, version: eq.version }), "retired update");
  await expect(422, call("qms.engineer", "POST", `equipment/${g2.id}/calibrations`, { body: { calibratedAt: iso(-60_000), result: "PASS" } }), "retired calibrate");
  await expect(422, call("qms.engineer", "POST", "msa-studies", { body: { studyType: "TYPE1", equipmentId: g2.id, tolerance: 1, reference: 10, values: Array.from({ length: 26 }, (_, i) => 10 + (i % 2) * 0.02) } }), "retired study");
});

console.log(`\nMETROLOGY E2E PASS ${passed}`);
