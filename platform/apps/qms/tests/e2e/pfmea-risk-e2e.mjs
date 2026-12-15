// PFMEA 위험 조회(DEC-QMS-WEB-054-1): RPN 산정·심각도 우선·임계값 파라미터·관리계획 연결 집계·권한을 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
// productId가 PLM 검증을 타므로 Mock PLM 연계 API(4071)에서 돌린다: QMS_API=http://127.0.0.1:4071/api/v1
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user) => (tokens[user] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=1000`)).json()).access_token);
async function call(user, method, path, { body, version } = {}) {
  const headers = { authorization: `Bearer ${await token(user)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text() };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const PRODUCT = "0190f5f8-7c20-7000-8000-00000000a001"; // Mock PLM 활성 제품 PCB-A100
const DIM = `RK-${run}`;
const row = (rowId, severity, occurrence, detection, extra = {}) => ({ rowId, processStep: "SMT 인쇄", failureMode: "납량 부족", effect: "접합 불량", severity, cause: "스텐실 마모", occurrence, detection, ...extra });
async function activate(base, r) {
  r = ok(await call("qms.engineer", "POST", `${base}/${r.id}/submit`, { version: r.version }), "submit");
  r = ok(await call("qms.reviewer", "POST", `${base}/${r.id}/review`, { version: r.version, body: { result: "APPROVED", comment: "검토" } }), "review");
  return ok(await call("qms.approver", "POST", `${base}/${r.id}/activate`, { version: r.version, body: base === "inspection-specifications" ? { comment: "승인" } : undefined }), "activate");
}

let pfmea; let draft;
await step("RPN·심각도 우선: 행별 판정·정렬·요약(관리계획 없음)", async () => {
  const items = [row("R01", 9, 8, 7, { recommendedAction: "스텐실 교체 주기 단축" }), row("R02", 8, 5, 5, { recommendedAction: "SPI 전수 검사" }), row("R03", 2, 2, 2), row("R04", 5, 5, 4), row("R05", 10, 1, 1)];
  pfmea = ok(await call("qms.engineer", "POST", "pfmeas", { body: { pfmeaNo: `RK-${run}`, revision: "A", title: "위험 조회 PFMEA", productId: PRODUCT, items } }), "create");
  draft = pfmea;
  const r = ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/risk`), "risk draft");
  assert.equal(r.threshold, 100); assert.equal(r.status, "DRAFT");
  assert.deepEqual(r.rows.map((x) => x.rowId), ["R01", "R02", "R04", "R05", "R03"], "required first, then RPN desc");
  const by = Object.fromEntries(r.rows.map((x) => [x.rowId, x]));
  assert.equal(by.R01.rpn, 504); assert.equal(by.R01.reason, "SEVERITY"); assert.equal(by.R01.hasRecommendedAction, true);
  assert.equal(by.R05.rpn, 10); assert.equal(by.R05.reason, "SEVERITY", "severity 10 is required even with RPN 10");
  assert.equal(by.R02.reason, "RPN"); assert.equal(by.R04.rpn, 100); assert.equal(by.R04.reason, "RPN", "RPN == threshold counts");
  assert.equal(by.R03.actionRequired, false); assert.equal(by.R03.reason, null);
  assert.deepEqual(r.summary, { total: 5, actionRequired: 4, withoutRecommendedAction: 2, withoutControlPlan: 4, withoutAnyAction: 4 });
});

await step("임계값 파라미터·입력 검증·권한·미등록", async () => {
  const hi = ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/risk?threshold=300`), "threshold 300");
  assert.equal(hi.threshold, 300);
  assert.deepEqual(hi.rows.filter((x) => x.actionRequired).map((x) => x.rowId).sort(), ["R01", "R05"]);
  const lo = ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/risk?threshold=8`), "threshold 8");
  assert.equal(lo.rows.find((x) => x.rowId === "R03").actionRequired, true, "RPN 8 >= 8");
  assert.equal(lo.rows.find((x) => x.rowId === "R03").reason, "RPN");
  await expect(400, call("qms.viewer", "GET", `pfmeas/${pfmea.id}/risk?threshold=0`), "zero threshold");
  await expect(400, call("qms.viewer", "GET", `pfmeas/${pfmea.id}/risk?threshold=1001`), "too large");
  await expect(400, call("qms.viewer", "GET", `pfmeas/${pfmea.id}/risk?threshold=abc`), "not a number");
  await expect(403, call("qms.inspector", "GET", `pfmeas/${pfmea.id}/risk`), "inspector");
  await expect(404, call("qms.viewer", "GET", `pfmeas/${crypto.randomUUID()}/risk`), "unknown");
});

await step("관리계획 연결 집계: ACTIVE 관리계획의 pfmeaRowId만 센다", async () => {
  const active = await activate("pfmeas", pfmea);
  const item = (code, extra = {}) => ({ characteristicCode: code, name: code, processStep: "SMT 인쇄", method: "SPI", sampleSize: "5", frequency: "Lot당", reactionPlan: "라인 정지", ...extra });
  let spec = ok(await call("qms.engineer", "POST", "inspection-specifications", { body: { code: `RKS-${run}`, revision: "A", inspectionType: "IN_PROCESS", productId: PRODUCT, effectiveFrom: new Date().toISOString(), characteristics: [{ code: DIM, name: "치수", valueType: "NUMERIC", required: true, lowerSpecLimit: "9.5", upperSpecLimit: "10.5", unit: "mm" }] } }), "spec");
  spec = await activate("inspection-specifications", spec);
  let plan = ok(await call("qms.engineer", "POST", "control-plans", { body: { planNo: `RKC-${run}`, revision: "A", phase: "PRE_LAUNCH", productId: PRODUCT, pfmeaId: active.id, items: [item(DIM, { pfmeaRowId: "R01" })] } }), "plan");
  const draftRisk = ok(await call("qms.viewer", "GET", `pfmeas/${active.id}/risk`), "risk with draft plan");
  assert.equal(draftRisk.rows.find((x) => x.rowId === "R01").controlPlanItems, 0, "DRAFT plans do not count");
  plan = await activate("control-plans", plan);
  assert.equal(plan.status, "ACTIVE");
  const r = ok(await call("qms.viewer", "GET", `pfmeas/${active.id}/risk`), "risk with active plan");
  assert.equal(r.status, "ACTIVE");
  assert.equal(r.rows.find((x) => x.rowId === "R01").controlPlanItems, 1);
  assert.equal(r.rows.find((x) => x.rowId === "R02").controlPlanItems, 0);
  assert.deepEqual(r.summary, { total: 5, actionRequired: 4, withoutRecommendedAction: 2, withoutControlPlan: 3, withoutAnyAction: 4 });
});

console.log(`pfmea risk e2e: ${passed}/3 passed`);
