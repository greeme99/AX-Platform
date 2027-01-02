// KPI 추이(DEC-QMS-WEB-057-2): 주·월 구간 시계열, 직전 기간 대비 증감, 필터·검증·권한을 실 PostgreSQL·OIDC 모드 API에서 검증한다.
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
const trend = (query = "", opts = {}) => call(opts.user ?? "qms.viewer", "GET", `kpi/trend${query ? `?${query}` : ""}`, { company: opts.company ?? CO });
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


const sumBuckets = (t, pick) => t.buckets.reduce((s, b) => s + pick(b), 0);
const contiguous = (t) => t.buckets.every((b, i) => i === 0 || new Date(`${b.from}T00:00:00Z`) - new Date(`${t.buckets[i - 1].to}T00:00:00Z`) === 86_400_000);

await step("입력 검증·권한·빈 회사: 구간이 빈틈 없이 이어지고 값은 0·null", async () => {
  const t = ok(await trend(), "empty week");
  assert.equal(t.granularity, "WEEK"); assert.equal(t.from, day(-29)); assert.equal(t.to, today);
  assert.ok(t.buckets.length >= 5 && t.buckets.length <= 6, `30 days → 5~6 weeks, got ${t.buckets.length}`);
  assert.equal(t.buckets[0].from, t.from); assert.equal(t.buckets.at(-1).to, t.to); assert.ok(contiguous(t));
  assert.ok(t.buckets.every((b) => b.inspection.completed === 0 && b.inspection.fpy === null && b.nonconformance.raised === 0 && b.capa.opened === 0 && b.copqTotal === null));
  assert.deepEqual(t.delta, { fpy: null, rejectRate: null, completed: 0, ncrRaised: 0, capaOpened: 0, capaClosed: 0 });
  assert.equal(t.previous.to, day(-30)); assert.equal(t.previous.from, day(-59));
  const m = ok(await trend("granularity=MONTH"), "empty month");
  assert.ok(m.buckets.length >= 1 && m.buckets.length <= 2 && contiguous(m)); assert.ok(m.buckets.every((b) => b.copqTotal === 0 && /^\d{4}-\d{2}$/.test(b.label)));
  for (const bad of ["granularity=DAY", "productId=nope"]) await expect(400, trend(bad), bad);
  for (const bad of ["from=2026-02-30", `from=${day(0)}&to=${day(-1)}`, `from=${day(-366)}&to=${today}`]) await expect(422, trend(bad), bad);
  assert.equal(ok(await trend(`from=${day(-365)}&to=${today}&granularity=MONTH`), "365").buckets.length >= 12, true);
  await expect(403, trend("", { user: "qms.inspector" }), "inspector");
  ok(await trend("", { user: "qms.approver" }), "approver");
});

await step("시계열: 오늘 완료한 Lot 3건이 마지막 구간에 모이고, 합계·FPY·증감이 맞는다", async () => {
  const LC = "1000"; const wc = `WCT${run}`;
  const lotCall = (user, method, path, opts = {}) => call(user, method, path, { ...opts, company: LC });
  const lotRun = async (nonconforming) => {
    const label = `T${++seq}`;
    const lot = ok(await lotCall("qms.inspector", "POST", "inspection-lots", { body: { inspectionType: "INCOMING", productId, workCenter: wc, lotNo: `${label}-${run}`, quantity: "1000", sourceReference: { sourceSystem: "ERP", referenceType: "GR", referenceId: `GR-${run}-${label}` } } }), `lot ${label}`);
    const started = ok(await lotCall("qms.inspector", "POST", `inspection-lots/${lot.id}/start`, { body: { comment: "시작" }, version: lot.version }), `start ${label}`);
    ok(await lotCall("qms.inspector", "POST", `inspection-lots/${lot.id}/measurements`, { body: { characteristicCode: "DIM", numericValue: "10", measuredAt: new Date().toISOString() }, version: started.version }), `measure ${label}`);
    return ok(await lotCall("qms.inspector", "POST", `inspection-lots/${lot.id}/complete`, { body: { sampleInspected: lot.sampling.sampleSize, nonconformingCount: nonconforming }, version: started.version + 1 }), `complete ${label}`);
  };
  const base = { code: `KT-${run}`, revision: "A", inspectionType: "INCOMING", productId, effectiveFrom: new Date().toISOString(), characteristics };
  let spec = ok(await lotCall("qms.engineer", "POST", "inspection-specifications", { body: { ...base, sampling } }), "spec");
  spec = ok(await lotCall("qms.engineer", "POST", `inspection-specifications/${spec.id}/submit`, { body: { comment: "제출" }, version: spec.version }), "submit");
  spec = ok(await lotCall("qms.reviewer", "POST", `inspection-specifications/${spec.id}/review`, { body: { result: "APPROVED", comment: "검토" }, version: spec.version }), "review");
  ok(await lotCall("qms.approver", "POST", `inspection-specifications/${spec.id}/activate`, { body: { comment: "승인" }, version: spec.version }), "activate");
  const lots = [await lotRun(0), await lotRun(0), await lotRun(3)];
  const linked = lots.filter((l) => l.nonconformanceId).length;
  const q = `workCenter=${wc}`;
  const w = ok(await trend(q, { company: LC }), "week");
  assert.equal(sumBuckets(w, (b) => b.inspection.completed), 3); assert.equal(w.buckets.at(-1).inspection.completed, 3, "today is in the last bucket");
  assert.deepEqual(w.buckets.at(-1).inspection, { completed: 3, pass: 2, fail: 1, conditional: 0, fpy: 0.667, rejectRate: 0.333 });
  assert.ok(w.buckets.slice(0, -1).every((b) => b.inspection.completed === 0));
  assert.equal(sumBuckets(w, (b) => b.nonconformance.raised), linked);
  assert.deepEqual(w.current.inspection, { completed: 3, pass: 2, fail: 1, conditional: 0, fpy: 0.667, rejectRate: 0.333 });
  assert.equal(w.previous.inspection.completed, 0); assert.equal(w.previous.inspection.fpy, null);
  // CAPA는 작업장 필터가 적용되지 않는 회사 전체 값이라 1000에서는 다른 시험의 데이터가 섞인다: 구간 합계·현재-직전과의 일치만 본다.
  assert.deepEqual({ ...w.delta, capaOpened: 0, capaClosed: 0 }, { fpy: null, rejectRate: null, completed: 3, ncrRaised: linked, capaOpened: 0, capaClosed: 0 });
  assert.equal(w.delta.capaOpened, w.current.capa.opened - w.previous.capa.opened); assert.equal(w.delta.capaClosed, w.current.capa.closed - w.previous.capa.closed);
  assert.equal(sumBuckets(w, (b) => b.capa.opened), w.current.capa.opened); assert.equal(sumBuckets(w, (b) => b.capa.closed), w.current.capa.closed);
  const m = ok(await trend(`${q}&granularity=MONTH`, { company: LC }), "month");
  assert.equal(sumBuckets(m, (b) => b.inspection.completed), 3); assert.equal(m.buckets.at(-1).inspection.completed, 3);
  assert.ok(m.buckets.every((b) => typeof b.copqTotal === "number"));
  assert.equal(ok(await trend(`workCenter=${wc}-OTHER`, { company: LC }), "other wc").current.inspection.completed, 0);
  assert.equal(ok(await trend(q), "other company").current.inspection.completed, 0, "isolation");
  const one = ok(await trend(`${q}&from=${today}&to=${today}`, { company: LC }), "today only");
  assert.equal(one.buckets.length, 1); assert.equal(one.buckets[0].inspection.completed, 3);
  assert.equal(one.previous.to, day(-1), "previous period is the same length right before");
});

await step("CAPA 시계열: 신규 CAPA가 구간 합계와 증감에 반영된다", async () => {
  const ncr = ok(await call("qms.engineer", "POST", "nonconformances", { body: { sourceType: "PROCESS", severity: "MAJOR", description: `trend ${run}`, affectedReference: { sourceSystem: "MES", referenceType: "LOT", referenceId: `T-${run}` } } }), "ncr");
  ok(await call("qms.engineer", "POST", "capas", { body: { title: `trend ${run}`, sourceReference: { sourceSystem: "QMS", referenceType: "NCR", referenceId: ncr.id }, dueDate: day(30) } }), "capa");
  const t = ok(await trend(), "after capa");
  assert.equal(sumBuckets(t, (b) => b.capa.opened), 1); assert.equal(t.buckets.at(-1).capa.opened, 1);
  assert.equal(sumBuckets(t, (b) => b.nonconformance.raised), 1); assert.equal(t.delta.capaOpened, 1); assert.equal(t.delta.ncrRaised, 1);
  assert.equal(ok(await trend("", { company: `${CO}X` }), "other company").current.capa.opened, 0);
});

console.log(`kpi trend e2e: ${passed}/3 passed`);
