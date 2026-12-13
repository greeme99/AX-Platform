// P5 현장 검사 화면 백엔드(작업장 검사 지시 필터·작업표준 문서 번호 스냅샷)를 실 PostgreSQL·OIDC 모드 API로 검증한다. 실행 방법은 tests/e2e/README.md.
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
const iso = (offset) => new Date(Date.now() + offset).toISOString();
const WC = `WC-${run}`;
const characteristics = [{ code: "DIM", name: "치수", valueType: "NUMERIC", required: true, unit: "mm", lowerSpecLimit: "9.5", upperSpecLimit: "10.5" }];
const specBody = { code: `KIO-${run}`, revision: "A", inspectionType: "INCOMING", productId, effectiveFrom: iso(0), characteristics };
const lotBody = (n, workCenter) => ({ inspectionType: "INCOMING", productId, lotNo: `K-${run}-${n}`, quantity: "5", workCenter, sourceReference: { sourceSystem: "MES", referenceType: "WO", referenceId: `WO-${run}-${n}` } });
let spec;

await step("검사 규격 작업표준: 문서 번호 형식 400·11건 400·null 400, 중복은 하나로, DRAFT 수정 반영", async () => {
  await expect(400, call("qms.engineer", "POST", "inspection-specifications", { body: { ...specBody, workInstructions: ["bad no"] } }), "pattern");
  await expect(400, call("qms.engineer", "POST", "inspection-specifications", { body: { ...specBody, workInstructions: Array.from({ length: 11 }, (_, i) => `WI-${i}`) } }), "max 10");
  await expect(400, call("qms.engineer", "POST", "inspection-specifications", { body: { ...specBody, workInstructions: [null] } }), "null item");
  spec = ok(await call("qms.engineer", "POST", "inspection-specifications", { body: { ...specBody, workInstructions: [`WI-${run}`, `WI-${run}`] } }), "spec");
  assert.deepEqual(spec.workInstructions, [`WI-${run}`]);
  spec = ok(await call("qms.engineer", "PATCH", `inspection-specifications/${spec.id}`, { body: { workInstructions: [`WI-${run}`, `SOP-${run}`] }, version: spec.version }), "update");
  assert.deepEqual(spec.workInstructions, [`WI-${run}`, `SOP-${run}`]);
  spec = ok(await call("qms.engineer", "POST", `inspection-specifications/${spec.id}/submit`, { body: { comment: "제출" }, version: spec.version }), "submit");
  spec = ok(await call("qms.reviewer", "POST", `inspection-specifications/${spec.id}/review`, { body: { result: "APPROVED", comment: "검토" }, version: spec.version }), "review");
  spec = ok(await call("qms.approver", "POST", `inspection-specifications/${spec.id}/activate`, { body: { comment: "승인" }, version: spec.version }), "activate");
});

await step("검사 로트 작업장: 형식 400, 생성 시 작업표준 스냅샷, 작업장·상태 필터", async () => {
  await expect(400, call("qms.inspector", "POST", "inspection-lots", { body: lotBody(0, "bad wc") }), "pattern");
  const a = ok(await call("qms.inspector", "POST", "inspection-lots", { body: lotBody(1, WC) }), "lot a");
  const b = ok(await call("qms.inspector", "POST", "inspection-lots", { body: lotBody(2, WC) }), "lot b");
  const c = ok(await call("qms.inspector", "POST", "inspection-lots", { body: lotBody(3) }), "lot c");
  assert.equal(a.workCenter, WC);
  assert.equal(c.workCenter, null);
  assert.deepEqual(a.specificationSnapshot.workInstructions, [`WI-${run}`, `SOP-${run}`]);
  ok(await call("qms.inspector", "POST", `inspection-lots/${b.id}/start`, { body: { comment: "시작" }, version: b.version }), "start b");
  const all = ok(await call("qms.viewer", "GET", `inspection-lots?workCenter=${WC}`), "list wc");
  assert.deepEqual(all.map((l) => l.id).sort(), [a.id, b.id].sort());
  const ready = ok(await call("qms.viewer", "GET", `inspection-lots?workCenter=${WC}&status=READY`), "list ready");
  assert.deepEqual(ready.map((l) => l.id), [a.id]);
  assert.equal(ready[0].specification.code, `KIO-${run}`);
});

console.log(`kiosk e2e: ${passed} passed`);
