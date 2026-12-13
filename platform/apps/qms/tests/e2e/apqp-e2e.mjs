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


// APQP·PPAP(DEC-QMS-WEB-046)를 실 PostgreSQL·OIDC 모드 API로 검증한다. 실행 방법은 tests/e2e/README.md.
// 제품 확인이 PLM 조회를 타므로 Mock PLM 연계 API(4071)에서 돌린다. PFMEA·관리계획·FAI 충족 여부는 DB 상태에 따라 분기한다.
const run = Date.now().toString(36).toUpperCase();
const PRODUCT = "0190f5f8-7c20-7000-8000-00000000a004"; // Mock PLM PCB-NEW
const url = (n) => ({ refType: "URL", refUri: `https://docs.test/${run}/${n}` });
let proj, ppap;
const deliver = (v, key, ref) => call("qms.engineer", "POST", `apqp-projects/${proj.id}/deliverables`, { version: v, body: { key, ...ref } });

await step("APQP project: create, validation, duplicate", async () => {
  const body = { projectNo: `AP-${run}`, title: "신규 PCB 개발", productId: PRODUCT };
  await expect(403, call("qms.viewer", "POST", "apqp-projects", { body }), "viewer cannot create");
  await expect(400, call("qms.engineer", "POST", "apqp-projects", { body: { ...body, productId: "x" } }), "bad product id");
  await expect(422, call("qms.engineer", "POST", "apqp-projects", { body: { ...body, productId: "0190f5f8-7c20-7000-8000-0000000000ff" } }), "unknown product");
  proj = ok(await call("qms.engineer", "POST", "apqp-projects", { body }), "create");
  assert.equal(proj.currentPhase, 1);
  assert.equal(proj.status, "ACTIVE");
  assert.equal(proj.deliverables.length, 13);
  assert.deepEqual(proj.gateMissing, ["PROJECT_PLAN", "DESIGN_GOALS"]);
  await expect(409, call("qms.engineer", "POST", "apqp-projects", { body }), "duplicate");
});

await step("deliverable evidence: URL scheme, system kind, future phase, unknown document", async () => {
  await expect(422, deliver(proj.version, "PROJECT_PLAN", { refType: "URL", refUri: "javascript:alert(1)" }), "non-http url");
  await expect(422, deliver(proj.version, "PFMEA", url(1)), "system deliverable");
  await expect(422, deliver(proj.version, "LESSONS_LEARNED", url(2)), "phase 5 not started");
  await expect(422, deliver(proj.version, "PROJECT_PLAN", { refType: "DOCUMENT", refId: crypto.randomUUID() }), "unknown document");
  await expect(400, deliver(proj.version, "NOPE", url(3)), "unknown key");
});

await step("gate 1: missing list 422, creator cannot approve, evidence then approve", async () => {
  const miss = await expect(422, call("qms.allrounder", "POST", `apqp-projects/${proj.id}/gates/approve`, { version: proj.version }), "no evidence");
  assert.match(JSON.stringify(miss), /PROJECT_PLAN, DESIGN_GOALS/);
  proj = ok(await deliver(proj.version, "PROJECT_PLAN", url(4)), "plan");
  proj = ok(await deliver(proj.version, "DESIGN_GOALS", url(5)), "goals");
  assert.deepEqual(proj.gateMissing, []);
  await expect(409, call("qms.approver", "POST", `apqp-projects/${proj.id}/gates/approve`, { version: proj.version - 1 }), "stale version");
  await expect(403, call("qms.engineer", "POST", `apqp-projects/${proj.id}/gates/approve`, { version: proj.version }), "engineer role");
  const own = ok(await call("qms.allrounder", "POST", "apqp-projects", { body: { projectNo: `AP2-${run}`, title: "self", productId: PRODUCT } }), "allrounder project");
  for (const [k, n] of [["PROJECT_PLAN", 6], ["DESIGN_GOALS", 7]]) own.version = ok(await call("qms.allrounder", "POST", `apqp-projects/${own.id}/deliverables`, { version: own.version, body: { key: k, ...url(n) } }), k).version;
  await expect(403, call("qms.allrounder", "POST", `apqp-projects/${own.id}/gates/approve`, { version: own.version }), "creator cannot approve own gate");
  proj = ok(await call("qms.approver", "POST", `apqp-projects/${proj.id}/gates/approve`, { version: proj.version }), "approve");
  assert.equal(proj.currentPhase, 2);
  assert.ok(proj.gates["1"].approvedBy);
});

await step("gates 2~3: advance, phase 3 blocked by process flow and system records", async () => {
  for (const [k, n] of [["DESIGN_REVIEW", 8], ["DRAWINGS_SPECS", 9]]) proj = ok(await deliver(proj.version, k, url(n)), k);
  proj = ok(await call("qms.approver", "POST", `apqp-projects/${proj.id}/gates/approve`, { version: proj.version }), "approve 2");
  assert.equal(proj.currentPhase, 3);
  assert.ok(proj.gateMissing.includes("PROCESS_FLOW"));
  const miss = await expect(422, call("qms.approver", "POST", `apqp-projects/${proj.id}/gates/approve`, { version: proj.version }), "phase 3 incomplete");
  assert.match(JSON.stringify(miss), /PROCESS_FLOW/);
  proj = ok(await deliver(proj.version, "PROCESS_FLOW", url(10)), "flow");
});

await step("full completion when product has ACTIVE PFMEA, control plan and APPROVED FAI (else gate stays blocked)", async () => {
  const sys = ok(await call("qms.engineer", "GET", `apqp-projects/${proj.id}`), "get").systemOk;
  if (sys.PFMEA && sys.CONTROL_PLAN) {
    proj = ok(await call("qms.approver", "POST", `apqp-projects/${proj.id}/gates/approve`, { version: proj.version }), "approve 3");
    assert.equal(proj.currentPhase, 4);
    proj = ok(await deliver(proj.version, "CAPABILITY_STUDY", url(11)), "capability");
    if (sys.FAI) {
      proj = ok(await call("qms.approver", "POST", `apqp-projects/${proj.id}/gates/approve`, { version: proj.version }), "approve 4");
      proj = ok(await deliver(proj.version, "LESSONS_LEARNED", url(12)), "lessons");
      proj = ok(await call("qms.approver", "POST", `apqp-projects/${proj.id}/gates/approve`, { version: proj.version }), "approve 5");
      assert.equal(proj.status, "COMPLETED");
      await expect(409, deliver(proj.version, "LESSONS_LEARNED", url(13)), "completed is read-only");
    } else {
      assert.ok(proj.gateMissing.includes("FAI"));
      await expect(422, call("qms.approver", "POST", `apqp-projects/${proj.id}/gates/approve`, { version: proj.version }), "phase 4 needs FAI");
    }
  } else {
    assert.ok(proj.gateMissing.some((k) => k === "PFMEA" || k === "CONTROL_PLAN"));
    await expect(422, call("qms.approver", "POST", `apqp-projects/${proj.id}/gates/approve`, { version: proj.version }), "phase 3 needs system records");
  }
});

await step("cancel: reason required, then read-only", async () => {
  const p = ok(await call("qms.engineer", "POST", "apqp-projects", { body: { projectNo: `AP3-${run}`, title: "취소", productId: PRODUCT } }), "create");
  await expect(400, call("qms.engineer", "POST", `apqp-projects/${p.id}/cancel`, { version: p.version, body: {} }), "reason required");
  const c = ok(await call("qms.engineer", "POST", `apqp-projects/${p.id}/cancel`, { version: p.version, body: { reason: "고객 요청 취소" } }), "cancel");
  assert.equal(c.status, "CANCELLED");
  await expect(409, call("qms.engineer", "POST", `apqp-projects/${p.id}/cancel`, { version: c.version, body: { reason: "again" } }), "already cancelled");
  const list = ok(await call("qms.viewer", "GET", "apqp-projects?status=CANCELLED"), "list");
  assert.ok(list.some((x) => x.id === p.id));
});

await step("PPAP level 1: create, required elements 422, N/A rules, submit", async () => {
  const body = { ppapNo: `PP-${run}`, productId: PRODUCT, apqpProjectId: proj.id, customerCode: "CUST-A", level: 1 };
  await expect(422, call("qms.engineer", "POST", "ppap-submissions", { body: { ...body, apqpProjectId: crypto.randomUUID() } }), "unknown project");
  await expect(400, call("qms.engineer", "POST", "ppap-submissions", { body: { ...body, level: 6 } }), "level 6");
  ppap = ok(await call("qms.engineer", "POST", "ppap-submissions", { body }), "create");
  assert.equal(ppap.status, "DRAFT");
  assert.equal(ppap.elements.length, 18);
  await expect(409, call("qms.engineer", "POST", "ppap-submissions", { body }), "duplicate");
  const miss = await expect(422, call("qms.engineer", "POST", `ppap-submissions/${ppap.id}/submit`, { version: ppap.version, body: {} }), "no evidence");
  assert.match(JSON.stringify(miss), /13, 18/);
  await expect(422, call("qms.engineer", "PATCH", `ppap-submissions/${ppap.id}`, { version: ppap.version, body: { elements: [{ no: 18, notApplicable: true, note: "사유 충분히 길게" }] } }), "PSW cannot be N/A");
  await expect(422, call("qms.engineer", "PATCH", `ppap-submissions/${ppap.id}`, { version: ppap.version, body: { elements: [{ no: 13, notApplicable: true, note: "짧음" }] } }), "short note");
  await expect(422, call("qms.engineer", "PATCH", `ppap-submissions/${ppap.id}`, { version: ppap.version, body: { elements: [{ no: 1, refType: "SYSTEM", refId: crypto.randomUUID() }] } }), "system ref on non-system element");
  await expect(422, call("qms.engineer", "PATCH", `ppap-submissions/${ppap.id}`, { version: ppap.version, body: { elements: [{ no: 6, refType: "SYSTEM", refId: crypto.randomUUID() }] } }), "unknown PFMEA");
  await expect(422, call("qms.engineer", "PATCH", `ppap-submissions/${ppap.id}`, { version: ppap.version, body: { elements: [{ no: 18, refType: "DOCUMENT", refId: crypto.randomUUID() }] } }), "unknown document");
  ppap = ok(await call("qms.engineer", "PATCH", `ppap-submissions/${ppap.id}`, { version: ppap.version, body: { elements: [{ no: 18, ...url(20) }, { no: 13, notApplicable: true, note: "외관 항목 없음" }] } }), "fill");
  ppap = ok(await call("qms.engineer", "POST", `ppap-submissions/${ppap.id}/submit`, { version: ppap.version, body: { customerDocumentNo: `CD-${run}` } }), "submit");
  assert.equal(ppap.status, "SUBMITTED");
  await expect(409, call("qms.engineer", "PATCH", `ppap-submissions/${ppap.id}`, { version: ppap.version, body: { level: 3 } }), "locked after submit");
});

await step("PPAP customer decision: submitter excluded, rejection needs note, approve is final", async () => {
  const own = ok(await call("qms.allrounder", "POST", "ppap-submissions", { body: { ppapNo: `PP2-${run}`, productId: PRODUCT, customerCode: "CUST-B", level: 1 } }), "allrounder create");
  let v = ok(await call("qms.allrounder", "PATCH", `ppap-submissions/${own.id}`, { version: own.version, body: { elements: [{ no: 18, ...url(21) }, { no: 13, ...url(22) }] } }), "fill").version;
  v = ok(await call("qms.allrounder", "POST", `ppap-submissions/${own.id}/submit`, { version: v, body: {} }), "submit").version;
  await expect(403, call("qms.allrounder", "POST", `ppap-submissions/${own.id}/decision`, { version: v, body: { decision: "APPROVED" } }), "submitter cannot decide");
  await expect(403, call("qms.engineer", "POST", `ppap-submissions/${ppap.id}/decision`, { version: ppap.version, body: { decision: "APPROVED" } }), "engineer role");
  await expect(422, call("qms.approver", "POST", `ppap-submissions/${ppap.id}/decision`, { version: ppap.version, body: { decision: "REJECTED" } }), "rejection needs note");
  const rej = ok(await call("qms.approver", "POST", `ppap-submissions/${ppap.id}/decision`, { version: ppap.version, body: { decision: "REJECTED", customerNote: "치수 자료 보완 요청" } }), "reject");
  assert.equal(rej.status, "REJECTED");
  await expect(409, call("qms.approver", "POST", `ppap-submissions/${ppap.id}/decision`, { version: rej.version, body: { decision: "APPROVED" } }), "decided is final");
  const appr = ok(await call("qms.approver", "POST", `ppap-submissions/${own.id}/decision`, { version: v, body: { decision: "APPROVED", customerNote: "승인" } }), "approve");
  assert.equal(appr.status, "APPROVED");
  const list = ok(await call("qms.viewer", "GET", `ppap-submissions?status=APPROVED&productId=${PRODUCT}`), "list");
  assert.ok(list.some((x) => x.id === own.id));
});

await step("PPAP level 3: 16 required elements, level change keeps evidence", async () => {
  const p = ok(await call("qms.engineer", "POST", "ppap-submissions", { body: { ppapNo: `PP3-${run}`, productId: PRODUCT, customerCode: "CUST-C", level: 3 } }), "create");
  const miss = await expect(422, call("qms.engineer", "POST", `ppap-submissions/${p.id}/submit`, { version: p.version, body: {} }), "level 3 empty");
  assert.match(JSON.stringify(miss), /1, 2, 3, 4/);
  const f = ok(await call("qms.engineer", "PATCH", `ppap-submissions/${p.id}`, { version: p.version, body: { elements: [{ no: 1, ...url(30) }] } }), "evidence");
  const l1 = ok(await call("qms.engineer", "PATCH", `ppap-submissions/${p.id}`, { version: f.version, body: { level: 1 } }), "level 1");
  assert.equal(l1.level, 1);
  assert.equal(l1.elements[0].requirement, "RETAIN");
  assert.equal(l1.elements[0].refType, "URL");
  await expect(422, call("qms.engineer", "PATCH", `ppap-submissions/${p.id}`, { version: l1.version, body: {} }), "empty patch");
});

console.log(`apqp e2e: ${passed} steps passed`);
