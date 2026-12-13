// 4M 변경관리(DEC-QMS-WEB-044)를 실 PostgreSQL·OIDC 모드 API로 검증한다. 실행 방법은 tests/e2e/README.md.
// productId·PLM ECR/ECO가 PLM 조회를 타므로 Mock PLM 연계 API(4071)에서 돌린다: QMS_API=http://127.0.0.1:4071/api/v1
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
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const PRODUCT = "0190f5f8-7c20-7000-8000-00000000a004"; // Mock PLM PCB-NEW(리비전 없음, 참조 가능)
const ECO = "0190f5f8-7c20-7000-8000-00000000c001", ECR_REJECTED = "0190f5f8-7c20-7000-8000-00000000c002";
const SPEC = `CS-${run}`, RP = `CRP-${run}`;
const characteristics = [{ code: "DIM", name: "치수", valueType: "NUMERIC", required: true, lowerSpecLimit: "9.5", upperSpecLimit: "10.5", unit: "mm" }];
const cr = (path, user, row, action, body) => call(user, "POST", `change-requests/${row.id}/${action}`, { version: row.version, body });

async function activeSpec(revision) {
  let s = ok(await call("qms.engineer", "POST", "inspection-specifications", { body: { code: SPEC, revision, inspectionType: "FINAL", productId: PRODUCT, effectiveFrom: new Date().toISOString(), characteristics } }), `spec ${revision}`);
  s = ok(await call("qms.engineer", "POST", `inspection-specifications/${s.id}/submit`, { version: s.version }), "spec submit");
  s = ok(await call("qms.reviewer", "POST", `inspection-specifications/${s.id}/review`, { version: s.version, body: { result: "APPROVED", comment: "검토" } }), "spec review");
  return ok(await call("qms.approver", "POST", `inspection-specifications/${s.id}/activate`, { version: s.version, body: { comment: "승인" } }), "spec activate");
}
async function activePlan(revision) {
  let p = ok(await call("qms.engineer", "POST", "reliability-plans", { body: { planNo: RP, revision, productId: PRODUCT, items: [{ itemNo: "T01", testType: "ORT", name: "고온 시험", condition: "85C 500h", intervalDays: 30, sampleSize: 5, allowedFailures: 0 }] } }), `plan ${revision}`);
  p = ok(await call("qms.engineer", "POST", `reliability-plans/${p.id}/submit`, { version: p.version }), "plan submit");
  return ok(await call("qms.approver", "POST", `reliability-plans/${p.id}/approve`, { version: p.version }), "plan approve");
}
async function passLot(n) {
  let lot = ok(await call("qms.inspector", "POST", "inspection-lots", { body: { inspectionType: "FINAL", productId: PRODUCT, lotNo: `CL-${run}-${n}`, quantity: "10", sourceReference: { sourceSystem: "MES", referenceType: "WO", referenceId: `WO-${run}-${n}` } } }), "lot");
  lot = ok(await call("qms.inspector", "POST", `inspection-lots/${lot.id}/start`, { version: lot.version, body: { comment: "시작" } }), "start");
  ok(await call("qms.inspector", "POST", `inspection-lots/${lot.id}/measurements`, { version: lot.version, body: { characteristicCode: "DIM", numericValue: "10.0", measuredAt: new Date().toISOString() } }), "measure");
  lot = ok(await call("qms.inspector", "GET", `inspection-lots/${lot.id}`), "get lot");
  lot = ok(await call("qms.inspector", "POST", `inspection-lots/${lot.id}/complete`, { version: lot.version, body: {} }), "complete");
  assert.equal(lot.decision, "PASS");
  return lot;
}

let specA, planA, row, other, lot1;
const base = { title: "A100 커넥터 공급사 변경", category: "MATERIAL", description: "커넥터 협력사 자재 변경", productId: PRODUCT };

await step("영향 대상 준비: 활성 검사기준·신뢰성 계획", async () => {
  specA = await activeSpec("A");
  planA = await activePlan("A");
});

await step("PLM ECR/ECO 조회", async () => {
  const list = ok(await call("qms.viewer", "GET", "change-requests/plm-changes?status=APPROVED"), "plm list");
  assert.ok(list.some((c) => c.id === ECO && c.changeNo === "ECO-2026-001" && c.type === "ECO"));
  assert.ok(!list.some((c) => c.id === ECR_REJECTED));
  await expect(400, call("qms.viewer", "GET", "change-requests/plm-changes?status=BOGUS"), "bad plm status");
});

await step("요청 생성: 입력 검증·권한·출처·PLM 연결·자동 영향 목록", async () => {
  const body = { ...base, changeNo: `CR-${run}`, origin: "SUPPLIER", supplierCode: "SUP-01", plmChangeId: ECO, customerApprovalRequired: true, tightenedLots: 2 };
  await expect(403, call("qms.approver", "POST", "change-requests", { body }), "approver cannot create");
  await expect(400, call("qms.engineer", "POST", "change-requests", { body: { ...body, category: "MONEY" } }), "bad category");
  await expect(400, call("qms.engineer", "POST", "change-requests", { body: { ...body, tightenedLots: 0 } }), "tightenedLots 0");
  await expect(422, call("qms.engineer", "POST", "change-requests", { body: { ...body, supplierCode: undefined } }), "supplier origin without code");
  await expect(422, call("qms.engineer", "POST", "change-requests", { body: { ...body, origin: "INTERNAL" } }), "internal origin with supplier code");
  await expect(422, call("qms.engineer", "POST", "change-requests", { body: { ...body, plmChangeId: ECR_REJECTED } }), "rejected PLM change");
  await expect(422, call("qms.engineer", "POST", "change-requests", { body: { ...body, plmChangeId: "0190f5f8-7c20-7000-8000-0000000000ff" } }), "unknown PLM change");
  await expect(422, call("qms.engineer", "POST", "change-requests", { body: { ...body, productId: "0190f5f8-7c20-7000-8000-00000000a002" } }), "obsolete PLM product");
  row = ok(await call("qms.engineer", "POST", "change-requests", { body }), "create");
  assert.equal(row.status, "DRAFT");
  assert.equal(row.plmChangeNo, "ECO-2026-001");
  assert.equal(row.plmChangeStatus, "APPROVED");
  const keys = row.impacts.map((i) => i.key);
  assert.ok(keys.includes(`INSPECTION_SPEC:${specA.id}`), "spec listed");
  assert.ok(keys.includes(`RELIABILITY_PLAN:${planA.id}`), "plan listed");
  assert.ok(row.impacts.every((i) => i.verdict === "PENDING"));
  await expect(409, call("qms.engineer", "POST", "change-requests", { body }), "duplicate changeNo");
  const bySupplier = ok(await call("qms.viewer", "GET", "change-requests?supplierCode=SUP-01"), "supplier filter");
  assert.ok(bySupplier.some((c) => c.id === row.id));
});

await step("판정: 미판정 제출 불가, 모르는 키 422, 전부 판정 후 제출", async () => {
  await expect(422, cr("", "qms.engineer", row, "submit"), "pending verdicts");
  await expect(422, call("qms.engineer", "PATCH", `change-requests/${row.id}`, { version: row.version, body: { impacts: [{ key: `PFMEA:${specA.id}`, verdict: "NO_IMPACT" }] } }), "unknown key");
  await expect(400, call("qms.engineer", "PATCH", `change-requests/${row.id}`, { version: row.version, body: { impacts: [{ key: `INSPECTION_SPEC:${specA.id}`, verdict: "PENDING" }] } }), "cannot reset to PENDING");
  const impacts = row.impacts.map((i) => ({ key: i.key, verdict: i.key === `INSPECTION_SPEC:${specA.id}` || i.key === `RELIABILITY_PLAN:${planA.id}` ? "REVISION_REQUIRED" : "NO_IMPACT", note: "판정" }));
  await expect(409, call("qms.engineer", "PATCH", `change-requests/${row.id}`, { version: row.version + 1, body: { impacts } }), "stale version");
  row = ok(await call("qms.engineer", "PATCH", `change-requests/${row.id}`, { version: row.version, body: { impacts } }), "verdicts");
  row = ok(await cr("", "qms.engineer", row, "submit"), "submit");
  assert.equal(row.status, "PENDING_APPROVAL");
  await expect(409, call("qms.engineer", "PATCH", `change-requests/${row.id}`, { version: row.version, body: { impacts } }), "no edit after submit");
});

await step("승인: 직무분리·역할", async () => {
  other = ok(await call("qms.allrounder", "POST", "change-requests", { body: { ...base, changeNo: `CR2-${run}`, origin: "INTERNAL" } }), "other");
  const verdicts = other.impacts.map((i) => ({ key: i.key, verdict: "NO_IMPACT" }));
  if (verdicts.length) other = ok(await call("qms.allrounder", "PATCH", `change-requests/${other.id}`, { version: other.version, body: { impacts: verdicts } }), "other verdicts");
  other = ok(await cr("", "qms.allrounder", other, "submit"), "other submit");
  await expect(403, cr("", "qms.allrounder", other, "approve"), "self approval");
  other = ok(await cr("", "qms.approver", other, "reject", { reason: "근거 부족" }), "reject");
  assert.equal(other.status, "REJECTED");
  await expect(403, cr("", "qms.engineer", row, "approve"), "engineer cannot approve");
  row = ok(await cr("", "qms.approver", row, "approve"), "approve");
  assert.equal(row.status, "APPROVED");
});

await step("시행: 고객 승인 증빙 필수", async () => {
  await expect(422, cr("", "qms.engineer", row, "implement", {}), "no customer approval");
  row = ok(await cr("", "qms.engineer", row, "implement", { customerApprovalReference: "CUST-PPAP-2026-07" }), "implement");
  assert.equal(row.status, "IN_IMPLEMENTATION");
  assert.ok(row.implementedAt);
});

await step("새 개정 연결: 같은 개정·잘못된 번호 거부, 활성 새 개정만", async () => {
  lot1 = await passLot(1); // 개정 전 Lot(시행 이후 생성이므로 강화 검사 카운트에 포함)
  await expect(422, cr("", "qms.engineer", row, "close", { verificationType: "LOT", verificationId: lot1.id }), "close before links");
  const specKey = `INSPECTION_SPEC:${specA.id}`, planKey = `RELIABILITY_PLAN:${planA.id}`;
  await expect(422, cr("", "qms.engineer", row, "revisions", { key: specKey, newItemId: specA.id }), "same revision");
  await expect(422, cr("", "qms.engineer", row, "revisions", { key: specKey, newItemId: planA.id }), "wrong item type");
  const specB = await activeSpec("B");
  const planB = await activePlan("B");
  row = ok(await cr("", "qms.engineer", row, "revisions", { key: specKey, newItemId: specB.id }), "link spec");
  row = ok(await cr("", "qms.engineer", row, "revisions", { key: planKey, newItemId: planB.id }), "link plan");
  const linked = row.impacts.find((i) => i.key === specKey);
  assert.equal(linked.newRevision, "B");
  const noImpact = row.impacts.find((i) => i.verdict === "NO_IMPACT");
  if (noImpact) await expect(422, cr("", "qms.engineer", row, "revisions", { key: noImpact.key, newItemId: specB.id }), "NO_IMPACT cannot link");
});

await step("종결: 검증 증빙·강화 검사 기간(2 Lot)", async () => {
  await expect(422, cr("", "qms.engineer", row, "close", { verificationType: "FAI", verificationId: lot1.id }), "wrong FAI id");
  await expect(422, cr("", "qms.engineer", row, "close", { verificationType: "LOT", verificationId: lot1.id }), "tightened 1/2");
  const lot2 = await passLot(2);
  await expect(403, cr("", "qms.inspector", row, "close", { verificationType: "LOT", verificationId: lot2.id }), "inspector cannot close");
  row = ok(await cr("", "qms.engineer", row, "close", { verificationType: "LOT", verificationId: lot2.id }), "close");
  assert.equal(row.status, "CLOSED");
  assert.equal(row.verificationId, lot2.id);
  await expect(409, cr("", "qms.engineer", row, "cancel", { reason: "취소" }), "closed cannot cancel");
});

console.log(`CHANGE E2E: ${passed} steps passed`);
