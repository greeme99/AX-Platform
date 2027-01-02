// 통합 KPI 대시보드(DEC-QMS-WEB-057-1): 검사 FPY·부적합·CAPA 집계, 제품·작업장 필터, 기간 검증, 권한, 회사 격리를 실 PostgreSQL·OIDC 모드 API에서 검증한다.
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
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text() };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const today = new Date().toISOString().slice(0, 10);
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const productId = "0190f5f8-7c20-7000-8000-00000000a001"; // Mock PLM 제품(회사가 실행마다 새로라 건수는 정확하다)
const dash = (query = "", opts = {}) => call(opts.user ?? "qms.viewer", "GET", `kpi/dashboard${query ? `?${query}` : ""}`, { company: opts.company ?? CO });
const CODE = `KPI-${run}`;
const characteristics = [{ code: "DIM", name: "치수", valueType: "NUMERIC", required: true, unit: "mm", lowerSpecLimit: "9.5", upperSpecLimit: "10.5" }];
const sampling = { scheme: "ISO2859_1", level: "II", aql: "1.0", everyMinutes: 60, everyUnits: 500 };
let seq = 0;
async function lotRun(nonconforming) {
  const label = `L${++seq}`;
  const lot = ok(await call("qms.inspector", "POST", "inspection-lots", { body: { inspectionType: "INCOMING", productId, workCenter: "WC-K", lotNo: `${label}-${run}`, quantity: "1000", sourceReference: { sourceSystem: "ERP", referenceType: "GR", referenceId: `GR-${run}-${label}` } } }), `lot ${label}`);
  const started = ok(await call("qms.inspector", "POST", `inspection-lots/${lot.id}/start`, { body: { comment: "시작" }, version: lot.version }), `start ${label}`);
  ok(await call("qms.inspector", "POST", `inspection-lots/${lot.id}/measurements`, { body: { characteristicCode: "DIM", numericValue: "10", measuredAt: new Date().toISOString() }, version: started.version }), `measure ${label}`);
  return ok(await call("qms.inspector", "POST", `inspection-lots/${lot.id}/complete`, { body: { sampleInspected: lot.sampling.sampleSize, nonconformingCount: nonconforming }, version: started.version + 1 }), `complete ${label}`);
}

await step("입력 검증·권한·빈 회사 기본값(30일, 비율 null)", async () => {
  const d = ok(await dash(), "empty");
  assert.equal(d.to, today); assert.equal(d.from, day(-29));
  assert.deepEqual(d.inspection, { completed: 0, pass: 0, fail: 0, conditional: 0, fpy: null, rejectRate: null });
  assert.deepEqual(d.nonconformance, { raised: 0, bySeverity: { MINOR: 0, MAJOR: 0, CRITICAL: 0 }, open: 0 });
  assert.deepEqual(d.capa, { opened: 0, closed: 0, openNow: 0, actionsOverdue: 0 });
  assert.equal(d.copq.total, 0); assert.equal(d.training.issues, 0); assert.equal(d.maintenance.failures, 0);
  assert.deepEqual(d.filters, { productId: null, workCenter: null });
  for (const bad of ["productId=nope", `workCenter=${"x".repeat(65)}`]) await expect(400, dash(bad), bad);
  for (const bad of ["from=2026-02-30", "from=yesterday", "to=2026/12/01", `from=${day(0)}&to=${day(-1)}`, `from=${day(-366)}&to=${today}`]) await expect(422, dash(bad), bad);
  ok(await dash(`from=${day(-365)}&to=${today}`), "365 days ok");
  await expect(403, dash("", { user: "qms.inspector" }), "inspector");
  for (const user of ["qms.engineer", "qms.reviewer", "qms.approver"]) ok(await dash("", { user }), user);
});

await step("검사: FPY·불합격률 집계, 작업장·제품·기간 필터, 부적합 연결, 회사 격리", async () => {
  // 제품은 회사별 PLM 사업장 매핑이 있어야 해서 회사 1000을 쓰고, 실행마다 고유한 작업장 코드로 건수를 가른다.
  const LC = "1000"; const wc = `WCK${run}`;
  const lotCall = (user, method, path, opts = {}) => call(user, method, path, { ...opts, company: LC });
  const lotRun = async (nonconforming) => {
    const label = `L${++seq}`;
    const lot = ok(await lotCall("qms.inspector", "POST", "inspection-lots", { body: { inspectionType: "INCOMING", productId, workCenter: wc, lotNo: `${label}-${run}`, quantity: "1000", sourceReference: { sourceSystem: "ERP", referenceType: "GR", referenceId: `GR-${run}-${label}` } } }), `lot ${label}`);
    const started = ok(await lotCall("qms.inspector", "POST", `inspection-lots/${lot.id}/start`, { body: { comment: "시작" }, version: lot.version }), `start ${label}`);
    ok(await lotCall("qms.inspector", "POST", `inspection-lots/${lot.id}/measurements`, { body: { characteristicCode: "DIM", numericValue: "10", measuredAt: new Date().toISOString() }, version: started.version }), `measure ${label}`);
    return ok(await lotCall("qms.inspector", "POST", `inspection-lots/${lot.id}/complete`, { body: { sampleInspected: lot.sampling.sampleSize, nonconformingCount: nonconforming }, version: started.version + 1 }), `complete ${label}`);
  };
  const base = { code: CODE, revision: "A", inspectionType: "INCOMING", productId, effectiveFrom: new Date().toISOString(), characteristics };
  let spec = ok(await lotCall("qms.engineer", "POST", "inspection-specifications", { body: { ...base, sampling } }), "spec");
  spec = ok(await lotCall("qms.engineer", "POST", `inspection-specifications/${spec.id}/submit`, { body: { comment: "제출" }, version: spec.version }), "submit");
  spec = ok(await lotCall("qms.reviewer", "POST", `inspection-specifications/${spec.id}/review`, { body: { result: "APPROVED", comment: "검토" }, version: spec.version }), "review");
  ok(await lotCall("qms.approver", "POST", `inspection-specifications/${spec.id}/activate`, { body: { comment: "승인" }, version: spec.version }), "activate");
  const before = ok(await dash("", { company: LC }), "before").inspection.completed;
  const lots = [await lotRun(0), await lotRun(0), await lotRun(3)]; // J 80 Ac2/Re3 → 합격 2, 불합격 1
  assert.deepEqual(lots.map((l) => l.decision), ["PASS", "PASS", "FAIL"]);
  const linked = lots.filter((l) => l.nonconformanceId).length;
  const q = `workCenter=${wc}`;
  const d = ok(await dash(q, { company: LC }), "by work center");
  assert.deepEqual(d.inspection, { completed: 3, pass: 2, fail: 1, conditional: 0, fpy: 0.667, rejectRate: 0.333 });
  assert.equal(d.nonconformance.raised, linked, "ncr linked to the lots");
  assert.deepEqual(d.filters, { productId: null, workCenter: wc });
  const both = ok(await dash(`${q}&productId=${productId}`, { company: LC }), "wc+product");
  assert.equal(both.inspection.completed, 3);
  assert.equal(ok(await dash("", { company: LC }), "company").inspection.completed, before + 3, "company total grows by 3");
  assert.equal(ok(await dash(`workCenter=${wc}-OTHER`, { company: LC }), "other wc").inspection.completed, 0);
  assert.equal(ok(await dash(`${q}&productId=${crypto.randomUUID()}`, { company: LC }), "other product").inspection.completed, 0);
  assert.equal(ok(await dash(`${q}&from=${day(-10)}&to=${day(-1)}`, { company: LC }), "past range").inspection.completed, 0, "completed today is outside a past range");
  assert.equal(ok(await dash(`${q}&from=${today}&to=${today}`, { company: LC }), "today only").inspection.completed, 3);
  assert.equal(ok(await dash(q), "other company").inspection.completed, 0, "isolation");
});

await step("CAPA: 신규·종결·진행 중·기한 초과 조치 집계", async () => {
  const ncr = ok(await call("qms.engineer", "POST", "nonconformances", { body: { sourceType: "PROCESS", severity: "CRITICAL", description: `kpi ${run}`, affectedReference: { sourceSystem: "MES", referenceType: "LOT", referenceId: `K-${run}` } } }), "ncr");
  const capa = ok(await call("qms.engineer", "POST", "capas", { body: { title: `kpi ${run}`, sourceReference: { sourceSystem: "QMS", referenceType: "NCR", referenceId: ncr.id }, dueDate: day(30) } }), "capa");
  ok(await call("qms.engineer", "POST", `capas/${capa.id}/actions`, { version: capa.version, body: { actionType: "CORRECTIVE", description: `조치 ${run}`, ownerId: "sub-qms.engineer", dueDate: day(-2) } }), "overdue action");
  const d = ok(await dash(), "after capa");
  assert.deepEqual(d.capa, { opened: 1, closed: 0, openNow: 1, actionsOverdue: 1 });
  assert.equal(d.nonconformance.bySeverity.CRITICAL, 1); assert.ok(d.nonconformance.open >= 1);
  assert.equal(d.nonconformance.raised, d.nonconformance.bySeverity.MINOR + d.nonconformance.bySeverity.MAJOR + d.nonconformance.bySeverity.CRITICAL);
  const other = ok(await dash("", { company: `${CO}X` }), "other company");
  assert.deepEqual(other.capa, { opened: 0, closed: 0, openNow: 0, actionsOverdue: 0 });
});

console.log(`kpi dashboard e2e: ${passed}/3 passed`);
