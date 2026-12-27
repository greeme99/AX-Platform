// 실행 중인 QMS API(4070)·PostgreSQL·Mock Keycloak(8081)으로 G0 흐름과 추적 연결을 검증하는 API E2E. 사용법은 README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = "http://127.0.0.1:4070/api/v1";
const tokenCache = {};
async function token(user, azp = "ax-qms-api") {
  const key = `${user}:${azp}`;
  tokenCache[key] ??= (await (await fetch(`http://127.0.0.1:8081/__token?user=${user}&azp=${azp}`)).json()).access_token;
  return tokenCache[key];
}
async function call(user, method, path, body, { version, key, azp } = {}) {
  const headers = { authorization: `Bearer ${await token(user, azp)}`, "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = key ?? crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36);
const productId = crypto.randomUUID();

await step("azp가 허용 목록 밖이면 401", async () => {
  assert.equal((await call("qms.engineer", "GET", "inspection-lots", undefined, { azp: "ax-platform-web" })).status, 401);
  assert.equal((await call("qms.engineer", "GET", "inspection-lots", undefined, { azp: "ax-qms-web" })).status, 200);
});

let spec;
await step("검사기준 작성·제출·검토·활성 (SoD 3-actor)", async () => {
  spec = ok(await call("qms.engineer", "POST", "inspection-specifications", { code: `IQC-${run}`, revision: "A", inspectionType: "INCOMING", productId, effectiveFrom: new Date().toISOString(), characteristics: [{ code: "DIM", name: "치수", valueType: "NUMERIC", required: true, lowerSpecLimit: "9.5", upperSpecLimit: "10.5", unit: "mm" }] }), "create spec");
  spec = ok(await call("qms.engineer", "POST", `inspection-specifications/${spec.id}/submit`, { comment: "제출" }, { version: spec.version }), "submit");
  spec = ok(await call("qms.reviewer", "POST", `inspection-specifications/${spec.id}/review`, { result: "APPROVED", comment: "검토" }, { version: spec.version }), "review");
  spec = ok(await call("qms.approver", "POST", `inspection-specifications/${spec.id}/activate`, { comment: "승인" }, { version: spec.version }), "activate");
  assert.equal(spec.status, "ACTIVE");
});

await step("역할 없는 쓰기 403", async () => {
  assert.equal((await call("qms.reviewer", "POST", "inspection-lots", { inspectionType: "INCOMING", productId, sourceReference: { sourceSystem: "ERP", referenceType: "PO", referenceId: "1" } })).status, 403);
});

await step("MES 결과↔QMS 검사 상관, 동시 재전송·규격 스냅샷·긴급 철회", async () => {
  const mesCreate = (user, body) => call(user, "POST", "inspection-lots", body, { azp: "ax-mes-api" });
  let p = ok(await call("qms.engineer", "POST", "inspection-specifications", { code: `MES-${run}`, revision: "A", inspectionType: "IN_PROCESS", productId, effectiveFrom: new Date().toISOString(), characteristics: [{ code: "VISUAL", name: "외관", valueType: "BOOLEAN", required: true }] }), "process spec");
  p = ok(await call("qms.engineer", "POST", `inspection-specifications/${p.id}/submit`, { comment: "제출" }, { version: p.version }), "submit");
  p = ok(await call("qms.reviewer", "POST", `inspection-specifications/${p.id}/review`, { result: "APPROVED", comment: "검토" }, { version: p.version }), "review");
  p = ok(await call("qms.approver", "POST", `inspection-specifications/${p.id}/activate`, { comment: "승인" }, { version: p.version }), "activate");
  const resultId = `result-${run}`;
  const body = { inspectionType: "IN_PROCESS", productId, specificationId: p.id, lotNo: `LOT-${run}`, quantity: "6", sourceReference: { sourceSystem: "MES", referenceType: "PRODUCTION_RESULT", referenceId: resultId }, mesCorrelation: { productionResultId: resultId, workOrderId: `wo-${run}`, lotId: `lot-${run}` } };
  assert.equal((await call("qms.inspector", "POST", "inspection-lots", body)).status, 403);
  const [a, b] = await Promise.all([mesCreate("qms.inspector", body), mesCreate("qms.inspector", body)]);
  assert.equal(a.status, 201, JSON.stringify(a.body)); assert.equal(b.status, 201, JSON.stringify(b.body)); assert.equal(a.body.id, b.body.id);
  assert.equal(a.body.specificationId, p.id); assert.equal(a.body.specificationSnapshot.characteristics[0].code, "VISUAL");
  const partialId = `result-partial-2-${run}`;
  const partialBody = { ...body, quantity: "4", sourceReference: { ...body.sourceReference, referenceId: partialId }, mesCorrelation: { ...body.mesCorrelation, productionResultId: partialId } };
  const partial = ok(await mesCreate("qms.inspector", partialBody), "second partial result");
  assert.notEqual(partial.id, a.body.id);
  assert.equal(partial.mesWorkOrderId, body.mesCorrelation.workOrderId);
  assert.equal(partial.mesLotId, body.mesCorrelation.lotId);
  let revised = ok(await call("qms.engineer", "POST", "inspection-specifications", { code: `MES-${run}`, revision: "B", inspectionType: "IN_PROCESS", productId, effectiveFrom: new Date().toISOString(), characteristics: [{ code: "VISUAL-B", name: "개정 외관", valueType: "BOOLEAN", required: true }] }), "revised spec");
  revised = ok(await call("qms.engineer", "POST", `inspection-specifications/${revised.id}/submit`, { comment: "제출" }, { version: revised.version }), "submit revision");
  revised = ok(await call("qms.reviewer", "POST", `inspection-specifications/${revised.id}/review`, { result: "APPROVED", comment: "검토" }, { version: revised.version }), "review revision");
  revised = ok(await call("qms.approver", "POST", `inspection-specifications/${revised.id}/activate`, { comment: "승인" }, { version: revised.version }), "activate revision");
  assert.equal(ok(await call("qms.inspector", "GET", `inspection-lots/${a.body.id}`), "frozen original").specificationSnapshot.characteristics[0].code, "VISUAL");
  assert.equal((await mesCreate("qms.inspector", { ...body, quantity: "7" })).status, 409);
  assert.equal((await mesCreate("qms.inspector", { ...body, mesCorrelation: undefined })).status, 422);
  assert.equal((await mesCreate("qms.reviewer", body)).status, 403);
  let ongoing = ok(await call("qms.inspector", "POST", `inspection-lots/${a.body.id}/start`, { comment: "시작" }, { version: a.body.version }), "start");
  assert.equal((await call("qms.inspector", "POST", `inspection-lots/${ongoing.id}/complete`, {}, { version: ongoing.version })).status, 422);
  ok(await call("qms.inspector", "POST", `inspection-lots/${ongoing.id}/measurements`, { characteristicCode: "VISUAL", booleanValue: true, measuredAt: new Date().toISOString() }, { version: ongoing.version }), "measure");
  ongoing = ok(await call("qms.inspector", "GET", `inspection-lots/${ongoing.id}`), "refresh");
  assert.equal((await call("qms.inspector", "POST", `inspection-specifications/${p.id}/emergency-withdraw`, { comment: "긴급 철회" }, { version: p.version })).status, 403);
  assert.equal(ok(await call("qms.approver", "POST", `inspection-specifications/${p.id}/emergency-withdraw`, { comment: "긴급 철회" }, { version: p.version }), "withdraw").status, "OBSOLETE");
  assert.equal((await call("qms.inspector", "POST", `inspection-lots/${ongoing.id}/complete`, {}, { version: ongoing.version })).status, 409);
  assert.equal((await call("qms.inspector", "POST", `inspection-lots/${ongoing.id}/measurements`, { characteristicCode: "VISUAL", booleanValue: true, measuredAt: new Date().toISOString() }, { version: ongoing.version })).status, 409);
  assert.equal((await mesCreate("qms.inspector", { ...body, sourceReference: { ...body.sourceReference, referenceId: `result-2-${run}` }, mesCorrelation: { ...body.mesCorrelation, productionResultId: `result-2-${run}` } })).status, 422);
  const revisedResultId = `result-revised-${run}`;
  const underRevisionB = ok(await mesCreate("qms.inspector", { ...body, specificationId: revised.id, sourceReference: { ...body.sourceReference, referenceId: revisedResultId }, mesCorrelation: { ...body.mesCorrelation, productionResultId: revisedResultId } }), "new revision remains usable");
  assert.equal(underRevisionB.specificationSnapshot.characteristics[0].code, "VISUAL-B");
  assert.equal(ok(await call("qms.inspector", "GET", `inspection-lots/${ongoing.id}`), "preserved").specificationSnapshot.characteristics[0].code, "VISUAL");
});

async function inspect(lotNo, value) {
  let lot = ok(await call("qms.inspector", "POST", "inspection-lots", { inspectionType: "INCOMING", productId, lotNo, quantity: "100", sourceReference: { sourceSystem: "ERP", referenceType: "PO", referenceId: `PO-${run}` } }), "create lot");
  lot = ok(await call("qms.inspector", "POST", `inspection-lots/${lot.id}/start`, { comment: "시작" }, { version: lot.version }), "start");
  ok(await call("qms.inspector", "POST", `inspection-lots/${lot.id}/measurements`, { characteristicCode: "DIM", numericValue: value, measuredAt: new Date().toISOString() }, { version: lot.version }), "measure");
  lot = ok(await call("qms.inspector", "GET", `inspection-lots/${lot.id}`), "get lot");
  return ok(await call("qms.inspector", "POST", `inspection-lots/${lot.id}/complete`, {}, { version: lot.version }), "complete");
}

let passLot, failLot;
await step("수입검사 합격·불합격 자동 판정과 NCR 자동 생성", async () => {
  passLot = await inspect(`CAP-${run}`, "10.1");
  failLot = await inspect(`RES-${run}`, "11.2");
  assert.equal(passLot.decision, "PASS");
  assert.equal(failLot.decision, "FAIL");
  assert.ok(failLot.nonconformanceId);
});

await step("Idempotency 재전송은 같은 결과, 다른 본문은 409", async () => {
  const key = crypto.randomUUID();
  const body = { title: `CAPA ${run}`, sourceReference: { sourceSystem: "QMS", referenceType: "NCR", referenceId: failLot.nonconformanceId }, dueDate: "2026-12-31" };
  const a = ok(await call("qms.engineer", "POST", "capas", body, { key }), "capa");
  const b = ok(await call("qms.engineer", "POST", "capas", body, { key }), "capa replay");
  assert.equal(a.id, b.id);
  assert.equal((await call("qms.engineer", "POST", "capas", { ...body, title: "다른 본문" }, { key })).status, 409);
});

await step("CAPA 조치 완료는 경로의 CAPA 소속 조치만(다른 CAPA 조치 404, DEC-040)", async () => {
  const ready = async (title) => {
    let c = ok(await call("qms.engineer", "POST", "capas", { title, sourceReference: { sourceSystem: "QMS", referenceType: "NCR", referenceId: failLot.nonconformanceId }, dueDate: "2026-12-31" }), "capa");
    c = ok(await call("qms.engineer", "PATCH", `capas/${c.id}`, { rootCause: "원인", effectivenessCriteria: "재발 0건", observationDays: 30 }, { version: c.version }), "patch");
    const action = ok(await call("qms.engineer", "POST", `capas/${c.id}/actions`, { actionType: "CORRECTIVE", description: "조치", ownerId: "sub-qms.engineer", dueDate: "2026-12-31" }, { version: c.version }), "action");
    c = ok(await call("qms.engineer", "GET", `capas/${c.id}`), "get");
    c = ok(await call("qms.engineer", "POST", `capas/${c.id}/submit`, { comment: "제출" }, { version: c.version }), "submit");
    c = ok(await call("qms.approver", "POST", `capas/${c.id}/approve`, { comment: "승인" }, { version: c.version }), "approve");
    c = ok(await call("qms.engineer", "POST", `capas/${c.id}/start`, { comment: "착수" }, { version: c.version }), "start");
    return { c, actionId: action.id ?? c.actions[0].id };
  };
  const A = await ready(`CAPA-A ${run}`), B = await ready(`CAPA-B ${run}`);
  const done = { evidenceUri: "https://files.example.com/capa.pdf", completedAt: new Date().toISOString() };
  assert.equal((await call("qms.engineer", "POST", `capas/${A.c.id}/actions/${B.actionId}/complete`, done)).status, 404);
  const b = ok(await call("qms.engineer", "GET", `capas/${B.c.id}`), "B unchanged");
  assert.equal(b.actions[0].status === "COMPLETED", false);
  ok(await call("qms.engineer", "POST", `capas/${A.c.id}/actions/${A.actionId}/complete`, done), "own action");
  assert.equal(ok(await call("qms.engineer", "GET", `capas/${A.c.id}`), "A").status, "EFFECTIVENESS_REVIEW");
});

// ---- 추적 연결 ----
const SN = { sourceSystem: "WMS", referenceType: "SERIAL", referenceId: `SN-${run}` };
const PCB = { sourceSystem: "MES", referenceType: "LOT", referenceId: `PCB-${run}` };
const CAP = { sourceSystem: "WMS", referenceType: "LOT", referenceId: `CAP-${run}` };
const RES = { sourceSystem: "WMS", referenceType: "LOT", referenceId: `RES-${run}` };
const link = (parent, child, user = "qms.inspector", extra = {}) => call(user, "POST", "trace-links", { parent, child, ...extra });
let pcbCap;

await step("추적 연결 기록 (SN ← PCB ← CAP, PCB ← RES)", async () => {
  ok(await link(SN, PCB, "qms.inspector", { quantity: "1" }), "SN<-PCB");
  pcbCap = ok(await link(PCB, CAP, "qms.inspector", { quantity: "4", note: "C12 위치" }), "PCB<-CAP");
  ok(await link({ ...PCB, sourceSystem: "mes", referenceType: "lot" }, RES), "PCB<-RES (대소문자 정규화)");
});

await step("자기참조 422, 중복 409, 순환 422, 역할 없음 403", async () => {
  assert.equal((await link(SN, SN)).status, 422);
  assert.equal((await link(PCB, CAP)).status, 409);
  const cycle = await link(CAP, SN);
  assert.equal(cycle.status, 422, JSON.stringify(cycle.body));
  assert.match(cycle.body.detail, /cycle/);
  assert.equal((await link(SN, { ...CAP, referenceId: "X" }, "qms.reviewer")).status, 403);
});

await step("역추적: SN → PCB → CAP·RES, 노드별 검사 Lot·판정·검사원·NCR", async () => {
  const graph = ok(await call("qms.approver", "GET", `trace-links/trace?${new URLSearchParams({ ...SN, direction: "backward" })}`), "trace");
  assert.deepEqual(graph.nodes.map((n) => [n.reference.referenceId, n.depth]), [[SN.referenceId, 0], [PCB.referenceId, 1], [CAP.referenceId, 2], [RES.referenceId, 2]]);
  const cap = graph.nodes.find((n) => n.reference.referenceId === CAP.referenceId);
  assert.equal(cap.inspectionLots[0].decision, "PASS");
  assert.deepEqual(cap.inspectionLots[0].inspectors, ["sub-qms.inspector"]);
  const res = graph.nodes.find((n) => n.reference.referenceId === RES.referenceId);
  assert.equal(res.inspectionLots[0].decision, "FAIL");
  assert.deepEqual(res.nonconformances.map((n) => n.id), [failLot.nonconformanceId]);
  assert.deepEqual(cap.nonconformances, []);
  assert.equal(graph.links.length, 3);
  assert.equal(graph.truncated, false);
});

await step("순추적: CAP → PCB → SN (사용처)", async () => {
  const graph = ok(await call("qms.approver", "GET", `trace-links/trace?${new URLSearchParams({ ...CAP, direction: "forward" })}`), "trace");
  assert.deepEqual(graph.nodes.map((n) => n.reference.referenceId), [CAP.referenceId, PCB.referenceId, SN.referenceId]);
});

await step("무효화는 engineer만, 원기록 보존, 이후 추적에서 제외, 재무효화 409", async () => {
  assert.equal((await call("qms.inspector", "POST", `trace-links/${pcbCap.id}/void`, { reason: "오입력" })).status, 403);
  const voidRec = ok(await call("qms.engineer", "POST", `trace-links/${pcbCap.id}/void`, { reason: "오입력" }), "void");
  assert.equal(voidRec.voidsLinkId, pcbCap.id);
  assert.equal((await call("qms.engineer", "POST", `trace-links/${pcbCap.id}/void`, { reason: "다시" })).status, 409);
  const graph = ok(await call("qms.approver", "GET", `trace-links/trace?${new URLSearchParams({ ...SN, direction: "backward" })}`), "trace");
  assert.ok(!graph.nodes.some((n) => n.reference.referenceId === CAP.referenceId));
  ok(await link(PCB, CAP), "무효화 후 같은 연결 재기록 허용");
});

await step("12단 계보에서 depth 상한·truncated, depth 범위 검증 400", async () => {
  const chain = Array.from({ length: 13 }, (_, i) => ({ sourceSystem: "MES", referenceType: "LOT", referenceId: `CHAIN-${run}-${i}` }));
  for (let i = 0; i < 12; i++) ok(await link(chain[i], chain[i + 1]), `chain ${i}`);
  const graph = ok(await call("qms.approver", "GET", `trace-links/trace?${new URLSearchParams({ ...chain[0], depth: "10" })}`), "trace");
  assert.equal(graph.nodes.length, 11);
  assert.equal(graph.truncated, true);
  const full = ok(await call("qms.approver", "GET", `trace-links/trace?${new URLSearchParams({ ...chain[0], depth: "20" })}`), "trace");
  assert.equal(full.nodes.length, 13);
  assert.equal(full.truncated, false);
  assert.equal((await call("qms.approver", "GET", `trace-links/trace?${new URLSearchParams({ ...chain[0], depth: "21" })}`)).status, 400);
});

await step("성능: 완제품 1대 ← 부품 Lot 200종 역추적 응답 시간", async () => {
  const root = { sourceSystem: "WMS", referenceType: "SERIAL", referenceId: `BIG-${run}` };
  for (let i = 0; i < 200; i++) ok(await link(root, { sourceSystem: "WMS", referenceType: "LOT", referenceId: `P-${run}-${i}` }), "bulk");
  const started = performance.now();
  const graph = ok(await call("qms.approver", "GET", `trace-links/trace?${new URLSearchParams(root)}`), "trace");
  const ms = Math.round(performance.now() - started);
  assert.equal(graph.nodes.length, 201);
  console.log(`      200 부품 역추적 ${ms}ms`);
  assert.ok(ms < 2000);
});

console.log(`\nE2E PASS ${passed}`);
