// 협력사 포털 평가표·공지(DEC-QMS-WEB-049-5)를 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const internal = {};
const internalToken = async (user) => (internal[user] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=1000`)).json()).access_token);
const portalToken = async (supplier) => (await (await fetch(`${IDP}/__portal-token?${new URLSearchParams({ supplier })}`)).json()).access_token;
async function send(token, method, path, { body, version } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : null };
}
const call = async (user, ...rest) => send(await internalToken(user), ...rest);
const as = (supplier) => async (...rest) => send(await portalToken(supplier), ...rest);
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const S = `SS${run}`, T = `ST${run}`;
const ps = as(S), pt = as(T);
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const DAY = 86400000;

await step("준비: 협력사 S(수입 2000개·NCR 3개 → 1500ppm)·T(데이터 없음)", async () => {
  for (const code of [S, T]) ok(await call("qms.engineer", "POST", "suppliers", { body: { code, name: `협력사 ${code}` } }), `supplier ${code}`);
  const productId = "0190f5f8-7c20-7000-8000-00000000a004"; // Mock PLM 제품
  const characteristics = [{ code: "T1", name: "두께", valueType: "NUMERIC", required: false, lowerSpecLimit: "1", upperSpecLimit: "2" }];
  let spec = ok(await call("qms.engineer", "POST", "inspection-specifications", { body: { code: `PN-${run}`, revision: "A", inspectionType: "INCOMING", productId, effectiveFrom: iso(0), characteristics } }), "spec");
  spec = ok(await call("qms.engineer", "POST", `inspection-specifications/${spec.id}/submit`, { body: { comment: "제출" }, version: spec.version }), "submit");
  spec = ok(await call("qms.reviewer", "POST", `inspection-specifications/${spec.id}/review`, { body: { result: "APPROVED", comment: "검토" }, version: spec.version }), "review");
  ok(await call("qms.approver", "POST", `inspection-specifications/${spec.id}/activate`, { body: { comment: "승인" }, version: spec.version }), "activate");
  const lot = ok(await call("qms.inspector", "POST", "inspection-lots", { body: { inspectionType: "INCOMING", productId, lotNo: `PN-${run}`, quantity: "2000", supplierCode: S, sourceReference: { sourceSystem: "ERP", referenceType: "GR", referenceId: `GRN-${run}` } } }), "lot");
  ok(await call("qms.engineer", "POST", "nonconformances", { body: { sourceType: "SUPPLIER", severity: "MAJOR", description: "도금 두께 미달", inspectionLotId: lot.id, quantity: "3", affectedReference: { sourceSystem: "ERP", referenceType: "GR", referenceId: `GRN-${run}` } } }), "ncr");
  ok(await call("qms.engineer", "POST", "scars", { body: { scarNo: `SN-${run}`, supplierCode: S, title: "평가표용", description: "d", dueAt: iso(7 * DAY) } }), "scar");
});

await step("평가표: 본인 지표·등급·6개월 추이만, 금액·타사 데이터 없음", async () => {
  const card = ok(await ps("GET", "portal/scorecard"), "S card");
  assert.equal(card.receivedQty, 2000); assert.equal(card.ppm, 1500); assert.equal(card.grade, "B"); assert.equal(card.lotsInspected, 1); assert.equal(card.scarsIssued, 1);
  assert.equal(card.trend.length, 6);
  assert.equal(card.trend[5].month, new Date().toISOString().slice(0, 7)); assert.equal(card.trend[5].ppm, 1500);
  assert.equal(card.trend[0].ppm, null);
  const text = JSON.stringify(card).toLowerCase();
  for (const k of ["copq", "chargeback", "amount", "supplierCode".toLowerCase()]) assert.ok(!text.includes(k), `leaked ${k}`);
  const none = ok(await pt("GET", "portal/scorecard"), "T card");
  assert.equal(none.ppm, null); assert.equal(none.grade, null); assert.equal(none.receivedQty, 0); assert.equal(none.trend.length, 6);
  await expect(401, send(await portalToken(S), "GET", "supplier-scorecard"), "portal token on internal scorecard");
});

const notices = {};
await step("공지 등록: engineer만, 전체·협력사 지정, 검증(미등록 404·과거 만료 422)", async () => {
  notices.all = ok(await call("qms.engineer", "POST", "supplier-notices", { body: { title: `전체 공지 ${run}`, body: "분기 평가 안내" } }), "all");
  notices.s = ok(await call("qms.engineer", "POST", "supplier-notices", { body: { title: `S 전용 ${run}`, body: "S만", supplierCode: S } }), "s");
  notices.t = ok(await call("qms.engineer", "POST", "supplier-notices", { body: { title: `T 전용 ${run}`, body: "T만", supplierCode: T } }), "t");
  assert.equal(notices.all.state, "ACTIVE");
  await expect(403, call("qms.viewer", "POST", "supplier-notices", { body: { title: "x", body: "y" } }), "viewer create");
  await expect(404, call("qms.engineer", "POST", "supplier-notices", { body: { title: "x", body: "y", supplierCode: `NOPE${run}` } }), "unknown supplier");
  await expect(422, call("qms.engineer", "POST", "supplier-notices", { body: { title: "x", body: "y", expiresAt: iso(-DAY) } }), "past expiry");
  await expect(400, call("qms.engineer", "POST", "supplier-notices", { body: { title: "", body: "y" } }), "empty title");
  assert.ok(ok(await call("qms.viewer", "GET", "supplier-notices"), "viewer list").some((n) => n.id === notices.all.id));
});

await step("포털 공지: 전체+본인 대상만, 작성자 비노출, 포털 토큰은 내부 목록 401", async () => {
  const s = ok(await ps("GET", "portal/notices"), "S notices");
  const ids = s.map((n) => n.id);
  assert.ok(ids.includes(notices.all.id) && ids.includes(notices.s.id) && !ids.includes(notices.t.id));
  assert.deepEqual(Object.keys(s[0]).sort(), ["body", "createdAt", "expiresAt", "id", "title"]);
  const t = ok(await pt("GET", "portal/notices"), "T notices").map((n) => n.id);
  assert.ok(t.includes(notices.all.id) && t.includes(notices.t.id) && !t.includes(notices.s.id));
  await expect(401, send(await portalToken(S), "GET", "supplier-notices"), "portal token on internal list");
  await expect(401, send(await portalToken(S), "POST", `supplier-notices/${notices.all.id}/withdraw`), "portal token withdraws");
});

await step("철회·만료: 철회하면 포털에서 사라지고 재철회는 그대로, 만료 시각이 지나면 숨김", async () => {
  await expect(403, call("qms.viewer", "POST", `supplier-notices/${notices.s.id}/withdraw`), "viewer withdraw");
  await expect(404, call("qms.engineer", "POST", `supplier-notices/${crypto.randomUUID()}/withdraw`), "unknown id");
  const w = ok(await call("qms.engineer", "POST", `supplier-notices/${notices.s.id}/withdraw`), "withdraw");
  assert.equal(w.state, "WITHDRAWN");
  const again = ok(await call("qms.engineer", "POST", `supplier-notices/${notices.s.id}/withdraw`), "withdraw again");
  assert.equal(again.withdrawnAt, w.withdrawnAt);
  assert.ok(!ok(await ps("GET", "portal/notices"), "S after").some((n) => n.id === notices.s.id));
  const brief = ok(await call("qms.engineer", "POST", "supplier-notices", { body: { title: `단기 ${run}`, body: "곧 만료", supplierCode: S, expiresAt: iso(1500) } }), "brief");
  assert.ok(ok(await ps("GET", "portal/notices"), "before expiry").some((n) => n.id === brief.id));
  await new Promise((r) => setTimeout(r, 2200));
  assert.ok(!ok(await ps("GET", "portal/notices"), "after expiry").some((n) => n.id === brief.id));
  assert.equal(ok(await call("qms.engineer", "GET", "supplier-notices"), "internal list").find((n) => n.id === brief.id).state, "EXPIRED");
});

console.log(`portal notice e2e: ${passed} steps passed`);
