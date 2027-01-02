// MES·ERP 수신 표준화(DEC-QMS-WEB-058-1): 정규화 수신·멱등(externalId)·검증·권한·실패 보관·재처리를 실 PostgreSQL·OIDC 모드 API에서 검증한다.
// Lot 수신은 PLM 제품이 필요해 회사 1000을 쓰고(고유 lotNo·externalId), 불량 수신은 실행마다 새 회사 코드를 쓴다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const run = Date.now().toString(36).toUpperCase();
const CO = `I${run}`;
const tokens = {};
const token = async (user, company) => (tokens[`${user}@${company}`] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=${company}`)).json()).access_token);
async function call(user, method, path, { body, company = CO } = {}) {
  const headers = { authorization: `Bearer ${await token(user, company)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text() };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const PRODUCT = "0190f5f8-7c20-7000-8000-00000000a001";
const now = () => new Date().toISOString();
const inbound = (body, user = "qms.inspector", company = CO) => call(user, "POST", "integrations/inbound", { body, company });
const list = async (query, company = CO) => (await expect(200, call("qms.viewer", "GET", `integrations/inbound?${query}`, { company }), "list"));

await step("Lot 수신: 정규화되어 검사 Lot이 만들어지고, 같은 externalId 재전송은 같은 결과·내용이 다르면 409", async () => {
  const externalId = `MES-LOT-${run}`;
  const payload = { productId: PRODUCT, lotNo: `IB-${run}`, quantity: 500, workCenter: `WCI${run}` };
  const first = await expect(201, inbound({ source: "MES", eventType: "LOT_RECEIVED", externalId, occurredAt: now(), payload }, "qms.inspector", "1000"), "first");
  assert.equal(first.status, "PROCESSED"); assert.equal(first.resultType, "InspectionLot"); assert.equal(first.attempts, 1); assert.equal(first.error, null);
  const lot = ok(await call("qms.inspector", "GET", `inspection-lots/${first.resultId}`, { company: "1000" }), "lot");
  assert.equal(lot.lotNo, `IB-${run}`); assert.equal(lot.inspectionType, "INCOMING"); assert.equal(String(lot.quantity), "500");
  assert.deepEqual(lot.sourceReference, { sourceSystem: "MES", referenceType: "LOT_RECEIVED", referenceId: externalId });
  // 키 순서를 바꾼 같은 내용 재전송: 새 기록 없이 기존 결과(200)
  const again = await expect(200, inbound({ source: "MES", eventType: "LOT_RECEIVED", externalId, occurredAt: first.occurredAt, payload: { workCenter: `WCI${run}`, quantity: 500, lotNo: `IB-${run}`, productId: PRODUCT } }, "qms.inspector", "1000"), "resend");
  assert.equal(again.id, first.id); assert.equal(again.resultId, first.resultId); assert.equal(again.attempts, 1);
  await expect(409, inbound({ source: "MES", eventType: "LOT_RECEIVED", externalId, occurredAt: first.occurredAt, payload: { ...payload, quantity: 501 } }, "qms.inspector", "1000"), "different content");
  // 같은 externalId라도 발신 시스템이 다르면 별개 이벤트
  const erp = await expect(201, inbound({ source: "ERP", eventType: "LOT_RECEIVED", externalId, occurredAt: now(), payload: { ...payload, lotNo: `IB2-${run}` } }, "qms.inspector", "1000"), "other source");
  assert.notEqual(erp.id, first.id);
  const mine = (await list(`eventType=LOT_RECEIVED&limit=200`, "1000")).filter((e) => e.externalId === externalId);
  assert.equal(mine.length, 2);
});

await step("검증·권한: 봉투 400, 내용 422(저장 안 함), 미래 시각 409, 역할별 이벤트 제한", async () => {
  const good = { source: "MES", eventType: "LOT_RECEIVED", externalId: `V-${run}`, occurredAt: now(), payload: { productId: PRODUCT, lotNo: `V-${run}`, quantity: 10 } };
  await expect(400, inbound({ ...good, source: "SAP" }, "qms.inspector", "1000"), "bad source");
  await expect(400, inbound({ ...good, eventType: "NOPE" }, "qms.inspector", "1000"), "bad event type");
  await expect(400, inbound({ ...good, externalId: "bad id!" }, "qms.inspector", "1000"), "bad externalId");
  await expect(400, inbound({ ...good, payload: undefined }, "qms.inspector", "1000"), "no payload");
  await expect(422, inbound({ ...good, payload: { ...good.payload, quantity: 0 } }, "qms.inspector", "1000"), "quantity 0");
  await expect(422, inbound({ ...good, payload: { ...good.payload, productId: "x" } }, "qms.inspector", "1000"), "productId");
  await expect(422, inbound({ ...good, eventType: "DEFECT_REPORTED", payload: { severity: "HUGE", description: "x" } }, "qms.engineer", "1000"), "severity");
  await expect(409, inbound({ ...good, occurredAt: new Date(Date.now() + 3_600_000).toISOString() }, "qms.inspector", "1000"), "future");
  await expect(403, inbound(good, "qms.viewer", "1000"), "viewer");
  await expect(403, inbound(good, "qms.engineer", "1000"), "engineer cannot send LOT_RECEIVED");
  await expect(403, inbound({ source: "MES", eventType: "DEFECT_REPORTED", externalId: `V2-${run}`, occurredAt: now(), payload: { severity: "MINOR", description: "x" } }, "qms.inspector", "1000"), "inspector cannot send DEFECT_REPORTED");
  assert.equal((await list("limit=200", "1000")).filter((e) => e.externalId.endsWith(`-${run}`) && e.externalId.startsWith("V")).length, 0, "rejected requests are not stored");
});

await step("실패 보관·재처리: 없는 불량 코드는 FAILED로 남고, 코드 등록 뒤 재처리하면 부적합이 만들어진다", async () => {
  const code = `IB-${run}`;
  const externalId = `MES-DEF-${run}`;
  const body = { source: "MES", eventType: "DEFECT_REPORTED", externalId, occurredAt: now(), payload: { severity: "MAJOR", description: "납땜 브리지", defectCodes: [code], referenceType: "WORK_ORDER", referenceId: `WO-${run}` } };
  const failed = await expect(201, inbound(body, "qms.engineer"), "defect");
  assert.equal(failed.status, "FAILED"); assert.equal(failed.attempts, 1); assert.equal(failed.resultId, null); assert.ok(failed.error && failed.error.length > 0, "error kept");
  assert.equal((await list("status=FAILED")).length, 1);
  await expect(403, call("qms.viewer", "POST", `integrations/inbound/${failed.id}/reprocess`), "viewer reprocess");
  const still = ok(await call("qms.engineer", "POST", `integrations/inbound/${failed.id}/reprocess`), "reprocess 1");
  assert.equal(still.status, "FAILED"); assert.equal(still.attempts, 2);
  ok(await call("qms.engineer", "POST", "defect-catalog", { body: { kind: "DEFECT", code, name: "수신 시험 불량" } }), "catalog");
  const done = ok(await call("qms.approver", "POST", `integrations/inbound/${failed.id}/reprocess`), "reprocess 2");
  assert.equal(done.status, "PROCESSED"); assert.equal(done.attempts, 3); assert.equal(done.resultType, "Nonconformance"); assert.equal(done.error, null); assert.ok(done.processedAt);
  const ncr = ok(await call("qms.engineer", "GET", `nonconformances/${done.resultId}`), "ncr");
  assert.equal(ncr.severity, "MAJOR"); assert.equal(ncr.sourceType, "PROCESS"); assert.deepEqual(ncr.defectCodes, [code]);
  assert.deepEqual(ncr.affectedReference, { sourceSystem: "MES", referenceType: "WORK_ORDER", referenceId: `WO-${run}` });
  await expect(409, call("qms.engineer", "POST", `integrations/inbound/${failed.id}/reprocess`), "already processed");
  const detail = ok(await call("qms.viewer", "GET", `integrations/inbound/${failed.id}`), "detail");
  assert.equal(detail.payload.description, "납땜 브리지"); assert.equal(detail.status, "PROCESSED");
  await expect(404, call("qms.viewer", "GET", `integrations/inbound/${failed.id}`, { company: `${CO}X` }), "other company");
  await expect(404, call("qms.engineer", "POST", `integrations/inbound/${crypto.randomUUID()}/reprocess`), "unknown");
  assert.equal((await list("status=FAILED")).length, 0);
  assert.equal((await list("source=MES&eventType=DEFECT_REPORTED")).length, 1);
});

console.log(`integration inbound e2e: ${passed}/3 passed`);
