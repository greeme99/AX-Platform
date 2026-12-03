// P6 고객 불만·8D(단계 순서 422·기한 초과 표시·묶기 규칙·D8 종결 전파), SCAR(직무분리 403·반려 후 재응답), 협력사 평가표(PPM·등급)를 실 PostgreSQL·OIDC 모드 API로 검증한다. 실행 방법은 tests/e2e/README.md.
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
const DAY = 86_400_000;
const iso = (offset) => new Date(Date.now() + offset).toISOString();
const complaint = (no, receivedOffset = 0) => call("qms.engineer", "POST", "complaints", { body: { complaintNo: `${no}-${run}`, customerCode: `CUST-${run}`, description: "단자 들뜸", severity: "MAJOR", receivedAt: iso(receivedOffset), quantity: "12" } });
const stage = (c, s, user = "qms.engineer") => call(user, "POST", `complaints/${c.id}/stages/${s}`, { body: { summary: `${s} 완료` }, version: c.version });

let main;
await step("불만 접수: 권한 403·중복 409·미래 접수일 422, 목록 current", async () => {
  await expect(403, call("qms.inspector", "POST", "complaints", { body: { complaintNo: `X-${run}`, customerCode: "C", description: "d", severity: "MINOR", receivedAt: iso(0) } }), "inspector");
  main = ok(await complaint("CC1"), "create");
  assert.equal(main.status, "OPEN");
  await expect(409, complaint("CC1"), "duplicate");
  await expect(422, complaint("CC9", 2 * DAY), "future");
  const list = ok(await call("qms.viewer", "GET", `complaints?customerCode=CUST-${run}`), "list");
  assert.equal(list.find((c) => c.id === main.id).current.stage, "D0");
});

await step("8D 단계: 잘못된 단계 400, 앞지르기 422, 순서 완료, 재완료 422, 버전 409", async () => {
  await expect(400, stage(main, "D9"), "bad stage");
  assert.match(detail(await expect(422, stage(main, "D1"), "skip")), /Complete D0 before D1/);
  main = ok(await stage(main, "D0"), "D0");
  assert.equal(main.status, "IN_PROGRESS");
  assert.equal(main.timeline[0].completed.completedBy !== undefined, true);
  await expect(422, stage(main, "D0"), "again");
  await expect(409, call("qms.engineer", "POST", `complaints/${main.id}/stages/D1`, { body: { summary: "x" }, version: main.version - 1 }), "stale version");
});

await step("기한 초과 표시: 3일 전 접수·D0 미완료는 overdue, overdue=true 필터", async () => {
  const late = ok(await complaint("CC2", -3 * DAY), "late");
  const detailView = ok(await call("qms.viewer", "GET", `complaints/${late.id}`), "detail");
  assert.equal(detailView.timeline[0].overdue, true);
  assert.equal(detailView.timeline[4].overdue, false, "D4 due in 10 days");
  const overdue = ok(await call("qms.viewer", "GET", `complaints?overdue=true&customerCode=CUST-${run}`), "overdue filter");
  assert.ok(overdue.some((c) => c.id === late.id) && overdue.every((c) => c.current.overdue));
});

let child, child2;
await step("묶기: 자기 자신·8D 시작 불만·이미 묶인 불만·부모 묶기 422, 자식 단계 완료 422", async () => {
  child = ok(await complaint("CC3"), "child");
  child2 = ok(await complaint("CC4"), "child2");
  await expect(422, call("qms.engineer", "POST", `complaints/${main.id}/group`, { body: { complaintIds: [main.id] }, version: main.version }), "self");
  const started = ok(await complaint("CC5"), "started");
  ok(await stage(started, "D0"), "start other");
  assert.match(detail(await expect(422, call("qms.engineer", "POST", `complaints/${main.id}/group`, { body: { complaintIds: [started.id] }, version: main.version }), "started child")), /already started/);
  main = ok(await call("qms.engineer", "POST", `complaints/${main.id}/group`, { body: { complaintIds: [child.id, child2.id] }, version: main.version }), "group");
  assert.deepEqual(main.children.map((c) => c.id).sort(), [child.id, child2.id].sort());
  const other = ok(await complaint("CC6"), "other parent");
  assert.match(detail(await expect(422, call("qms.engineer", "POST", `complaints/${other.id}/group`, { body: { complaintIds: [child.id] }, version: other.version }), "regroup")), /already grouped/);
  await expect(422, call("qms.engineer", "POST", `complaints/${other.id}/group`, { body: { complaintIds: [main.id] }, version: other.version }), "group a parent");
  const c = ok(await call("qms.viewer", "GET", `complaints/${child.id}`), "child detail");
  assert.equal(c.parent.id, main.id);
  await expect(422, stage(c, "D0"), "child stage");
});

await step("D8 완료 = 종결, 묶인 자식 동시 종결, 종결 후 단계 409", async () => {
  for (const s of ["D1", "D2", "D3", "D4", "D5", "D6", "D7", "D8"]) main = ok(await stage(main, s), s);
  assert.equal(main.status, "CLOSED");
  assert.ok(main.closedAt);
  for (const id of [child.id, child2.id]) assert.equal(ok(await call("qms.viewer", "GET", `complaints/${id}`), "child").status, "CLOSED");
  await expect(409, stage(main, "D8"), "closed");
});

const supplierA = `SUPA-${run}`;
let scar;
await step("SCAR 발행: 권한 403·과거 기한 422·중복 409", async () => {
  const body = { scarNo: `SCAR-${run}`, supplierCode: supplierA, title: "도금 두께 미달", description: "수입검사 불합격", dueAt: iso(14 * DAY), complaintId: main.id };
  await expect(403, call("qms.reviewer", "POST", "scars", { body }), "reviewer issue");
  await expect(422, call("qms.engineer", "POST", "scars", { body: { ...body, scarNo: `SCAR2-${run}`, dueAt: iso(-DAY) } }), "past due");
  scar = ok(await call("qms.engineer", "POST", "scars", { body }), "issue");
  assert.equal(scar.status, "ISSUED");
  await expect(409, call("qms.engineer", "POST", "scars", { body }), "duplicate");
});

const response = { containment: "재고 전수 선별", rootCause: "도금액 농도 관리 누락", correctiveAction: "농도 자동 측정 도입" };
await step("SCAR 직무분리: 응답 전 검토 409, 발행자 겸 검토자(qms.allrounder) 403, 응답 입력자 403", async () => {
  await expect(409, call("qms.reviewer", "POST", `scars/${scar.id}/review`, { body: { result: "ACCEPTED" }, version: scar.version }), "review before response");
  // allrounder가 발행·응답하고 같은 사람이 검토 → 403.
  let own = ok(await call("qms.allrounder", "POST", "scars", { body: { scarNo: `SCAR3-${run}`, supplierCode: supplierA, title: "자기 검토", description: "d", dueAt: iso(7 * DAY) } }), "own issue");
  own = ok(await call("qms.allrounder", "POST", `scars/${own.id}/response`, { body: response, version: own.version }), "own respond");
  await expect(403, call("qms.allrounder", "POST", `scars/${own.id}/review`, { body: { result: "ACCEPTED" }, version: own.version }), "self review");
  // 다른 엔지니어가 발행한 SCAR에 allrounder가 응답 입력 후 검토 → 403.
  scar = ok(await call("qms.allrounder", "POST", `scars/${scar.id}/response`, { body: response, version: scar.version }), "respond");
  assert.equal(scar.status, "RESPONDED");
  assert.ok(scar.firstRespondedAt);
  await expect(403, call("qms.allrounder", "POST", `scars/${scar.id}/review`, { body: { result: "ACCEPTED" }, version: scar.version }), "entered-by review");
  await expect(409, call("qms.engineer", "POST", `scars/${scar.id}/response`, { body: response, version: scar.version }), "respond twice");
});

await step("SCAR 반려(사유 필수 422) → ISSUED 재응답 → 수용 CLOSED, 첫 응답 시각 유지", async () => {
  await expect(422, call("qms.reviewer", "POST", `scars/${scar.id}/review`, { body: { result: "REJECTED" }, version: scar.version }), "reject without comment");
  const first = scar.firstRespondedAt;
  scar = ok(await call("qms.reviewer", "POST", `scars/${scar.id}/review`, { body: { result: "REJECTED", comment: "유효성 증거 없음" }, version: scar.version }), "reject");
  assert.equal(scar.status, "ISSUED");
  scar = ok(await call("qms.engineer", "POST", `scars/${scar.id}/response`, { body: { ...response, preventiveAction: "FMEA 갱신" }, version: scar.version }), "re-respond");
  assert.equal(scar.responses.length, 2);
  assert.equal(scar.firstRespondedAt, first, "first response time kept");
  scar = ok(await call("qms.reviewer", "POST", `scars/${scar.id}/review`, { body: { result: "ACCEPTED", comment: "확인" }, version: scar.version }), "accept");
  assert.equal(scar.status, "CLOSED");
  assert.equal(scar.reviews.length, 2);
  // 반려한 검토자는 재응답을 입력할 수 없고, 이전 응답 입력자는 재응답 후에도 검토할 수 없다.
  // (a) 반려한 검토자(allrounder)는 재응답 입력 403, 반려하지 않은 사람의 재응답 후 같은 검토자가 수용 가능.
  let cyc = ok(await call("qms.engineer", "POST", "scars", { body: { scarNo: `SCAR4-${run}`, supplierCode: `SUPC-${run}`, title: "주기", description: "d", dueAt: iso(7 * DAY) } }), "cycle issue");
  cyc = ok(await call("qms.lineengineer", "POST", `scars/${cyc.id}/response`, { body: response, version: cyc.version }), "cycle respond");
  cyc = ok(await call("qms.allrounder", "POST", `scars/${cyc.id}/review`, { body: { result: "REJECTED", comment: "보완" }, version: cyc.version }), "cycle reject");
  await expect(403, call("qms.allrounder", "POST", `scars/${cyc.id}/response`, { body: response, version: cyc.version }), "reviewer re-responds");
  cyc = ok(await call("qms.lineengineer", "POST", `scars/${cyc.id}/response`, { body: response, version: cyc.version }), "re-respond");
  cyc = ok(await call("qms.allrounder", "POST", `scars/${cyc.id}/review`, { body: { result: "ACCEPTED", comment: "확인" }, version: cyc.version }), "same reviewer accepts");
  assert.equal(cyc.status, "CLOSED");
  // (b) 첫 응답 입력자(allrounder)는 다른 사람이 재응답한 뒤에도 검토 403(마지막 입력자만 비교하던 허점).
  let cyc2 = ok(await call("qms.engineer", "POST", "scars", { body: { scarNo: `SCAR5-${run}`, supplierCode: `SUPC-${run}`, title: "주기2", description: "d", dueAt: iso(7 * DAY) } }), "cycle2 issue");
  cyc2 = ok(await call("qms.allrounder", "POST", `scars/${cyc2.id}/response`, { body: response, version: cyc2.version }), "cycle2 respond");
  cyc2 = ok(await call("qms.reviewer", "POST", `scars/${cyc2.id}/review`, { body: { result: "REJECTED", comment: "보완" }, version: cyc2.version }), "cycle2 reject");
  cyc2 = ok(await call("qms.lineengineer", "POST", `scars/${cyc2.id}/response`, { body: response, version: cyc2.version }), "cycle2 re-respond");
  await expect(403, call("qms.allrounder", "POST", `scars/${cyc2.id}/review`, { body: { result: "ACCEPTED" }, version: cyc2.version }), "earlier responder reviews");
});

await step("SCAR 반려 상한: 10회 반려 후 11번째 반려 422(에스컬레이션)", async () => {
  let s = ok(await call("qms.engineer", "POST", "scars", { body: { scarNo: `SCARX-${run}`, supplierCode: `SUPX-${run}`, title: "반려 상한", description: "d", dueAt: iso(7 * DAY) } }), "cap issue");
  for (let i = 0; i < 10; i++) {
    s = ok(await call("qms.lineengineer", "POST", `scars/${s.id}/response`, { body: response, version: s.version }), `cap respond ${i}`);
    s = ok(await call("qms.reviewer", "POST", `scars/${s.id}/review`, { body: { result: "REJECTED", comment: `반려 ${i}` }, version: s.version }), `cap reject ${i}`);
  }
  s = ok(await call("qms.lineengineer", "POST", `scars/${s.id}/response`, { body: response, version: s.version }), "cap respond 10");
  assert.match(detail(await expect(422, call("qms.reviewer", "POST", `scars/${s.id}/review`, { body: { result: "REJECTED", comment: "또" }, version: s.version }), "11th reject")), /at most 10/);
  assert.equal(ok(await call("qms.reviewer", "POST", `scars/${s.id}/review`, { body: { result: "ACCEPTED", comment: "수용" }, version: s.version }), "accept after cap").status, "CLOSED");
});

await step("협력사 평가표: 수입 2000·NCR 3 → 1500ppm B, SCAR 집계, 기간 422", async () => {
  const supplierB = `SUPB-${run}`;
  const productId = crypto.randomUUID();
  const characteristics = [{ code: "T1", name: "두께", valueType: "NUMERIC", required: false, lowerSpecLimit: "1", upperSpecLimit: "2" }];
  let spec = ok(await call("qms.engineer", "POST", "inspection-specifications", { body: { code: `P6-${run}`, revision: "A", inspectionType: "INCOMING", productId, effectiveFrom: iso(0), characteristics } }), "spec");
  spec = ok(await call("qms.engineer", "POST", `inspection-specifications/${spec.id}/submit`, { body: { comment: "제출" }, version: spec.version }), "submit");
  spec = ok(await call("qms.reviewer", "POST", `inspection-specifications/${spec.id}/review`, { body: { result: "APPROVED", comment: "검토" }, version: spec.version }), "review");
  ok(await call("qms.approver", "POST", `inspection-specifications/${spec.id}/activate`, { body: { comment: "승인" }, version: spec.version }), "activate");
  const lot = ok(await call("qms.inspector", "POST", "inspection-lots", { body: { inspectionType: "INCOMING", productId, lotNo: `P6-${run}`, quantity: "2000", supplierCode: supplierB, sourceReference: { sourceSystem: "ERP", referenceType: "GR", referenceId: `GR6-${run}` } } }), "lot");
  assert.equal(lot.supplierCode, supplierB);
  assert.match(detail(await expect(422, call("qms.inspector", "POST", "inspection-lots", { body: { inspectionType: "FINAL", productId, lotNo: `P6F-${run}`, quantity: "10", supplierCode: supplierB, sourceReference: { sourceSystem: "MES", referenceType: "WO", referenceId: `WO6-${run}` } } }), "supplier on FINAL")), /INCOMING/);
  // 기한이 안 온 미응답 SCAR은 기한 내 응답률 분모에서 빠진다(응답률 null, 등급 C로 떨어지지 않음).
  const supplierD = `SUPD-${run}`;
  ok(await call("qms.engineer", "POST", "scars", { body: { scarNo: `SCARD-${run}`, supplierCode: supplierD, title: "미도래", description: "d", dueAt: iso(10 * DAY) } }), "not-yet-due scar");
  ok(await call("qms.engineer", "POST", "nonconformances", { body: { sourceType: "SUPPLIER", severity: "MAJOR", description: "도금 두께 미달", inspectionLotId: lot.id, quantity: "3", affectedReference: { sourceSystem: "ERP", referenceType: "GR", referenceId: `GR6-${run}` } } }), "ncr");
  const card = ok(await call("qms.viewer", "GET", "supplier-scorecard"), "scorecard");
  const b = card.suppliers.find((s) => s.supplierCode === supplierB);
  assert.equal(b.receivedQty, 2000);
  assert.equal(b.nonconformingQty, 3);
  assert.equal(b.ppm, 1500);
  assert.equal(b.grade, "B");
  const a = card.suppliers.find((s) => s.supplierCode === supplierA);
  assert.equal(a.scarsIssued, 2);
  assert.equal(a.scarsClosed, 1);
  assert.equal(a.scarsOnTime, 2);
  assert.equal(a.ppm, null, "no incoming lots");
  assert.equal(a.grade, null);
  const d = card.suppliers.find((s) => s.supplierCode === supplierD);
  assert.equal(d.scarsIssued, 1);
  assert.equal(d.scarOnTimeRate, null, "not-yet-due SCAR is not judged");
  await expect(422, call("qms.viewer", "GET", `supplier-scorecard?from=${iso(0)}&to=${iso(-DAY)}`), "inverted period");
  await expect(422, call("qms.viewer", "GET", `supplier-scorecard?from=${iso(-400 * DAY)}&to=${iso(0)}`), "period too long");
});

console.log(`\nP6 E2E PASS ${passed}`);
