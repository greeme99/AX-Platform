// P8 양산 전 품질계획(PFMEA·관리계획·초도품 검사)을 실 PostgreSQL·OIDC 모드 API로 검증한다(DEC-QMS-WEB-034). 실행 방법은 tests/e2e/README.md.
// productId가 PLM 검증을 타므로 Mock PLM 연계 API(4071)에서 돌린다: QMS_API=http://127.0.0.1:4071/api/v1
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user, company = "1000") => (tokens[`${user}@${company}`] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=${company}`)).json()).access_token);
async function call(user, method, path, { body, version, company } = {}) {
  const headers = { authorization: `Bearer ${await token(user, company)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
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
const PRODUCT = "0190f5f8-7c20-7000-8000-00000000a001"; // Mock PLM 활성 제품 PCB-A100
const DIM = `DIM-${run}`;
const OKC = `OK-${run}`;
const row = (rowId, severity, occurrence, detection, extra = {}) => ({ rowId, processStep: "SMT 인쇄", failureMode: "납량 부족", effect: "접합 불량", severity, cause: "스텐실 마모", occurrence, detection, ...extra });

// 같은 흐름(제출→검토→승인)을 끝까지 태운다. 중간 결과를 돌려준다.
const flow = {
  async submit(base, user, r) { return ok(await call(user, "POST", `${base}/${r.id}/submit`, { version: r.version }), `submit ${base}`); },
  async review(base, user, r, result = "APPROVED") { return ok(await call(user, "POST", `${base}/${r.id}/review`, { version: r.version, body: { result, comment: "검토" } }), `review ${base}`); },
  activate(base, user, r) { return call(user, "POST", `${base}/${r.id}/activate`, { version: r.version }); },
};
async function activateAll(base, r, author = "qms.engineer") {
  r = await flow.submit(base, author, r);
  r = await flow.review(base, "qms.reviewer", r);
  return ok(await flow.activate(base, "qms.approver", r), `activate ${base}`);
}
async function activeSpec(code, characteristics) {
  let s = ok(await call("qms.engineer", "POST", "inspection-specifications", { body: { code, revision: "A", inspectionType: "IN_PROCESS", productId: PRODUCT, effectiveFrom: new Date().toISOString(), characteristics } }), `spec ${code}`);
  s = ok(await call("qms.engineer", "POST", `inspection-specifications/${s.id}/submit`, { version: s.version }), "spec submit");
  s = ok(await call("qms.reviewer", "POST", `inspection-specifications/${s.id}/review`, { version: s.version, body: { result: "APPROVED", comment: "검토" } }), "spec review");
  return ok(await call("qms.approver", "POST", `inspection-specifications/${s.id}/activate`, { version: s.version, body: { comment: "승인" } }), "spec activate");
}

let pfmeaA, pfmeaB, planA, planB, fai1, fai2, ncr;

await step("PFMEA: AP 서버 산정, 클라이언트 ap·입력·권한·PLM 검증", async () => {
  const body = { pfmeaNo: `PF-${run}`, revision: "A", title: "SMT 공정 PFMEA", productId: PRODUCT, items: [row("R01", 9, 8, 7), row("R02", 8, 4, 5), row("R03", 2, 2, 2)] };
  await expect(403, call("qms.reviewer", "POST", "pfmeas", { body }), "reviewer cannot create");
  await expect(400, call("qms.engineer", "POST", "pfmeas", { body: { ...body, items: [{ ...row("R01", 9, 8, 7), ap: "L" }] } }), "client ap rejected");
  await expect(400, call("qms.engineer", "POST", "pfmeas", { body: { ...body, items: [row("R01", 11, 1, 1)] } }), "severity 11");
  assert.match(detail(await expect(422, call("qms.engineer", "POST", "pfmeas", { body: { ...body, items: [row("R01", 1, 1, 1), row("R01", 2, 2, 2)] } }), "dup rowId")), /R01/);
  await expect(422, call("qms.engineer", "POST", "pfmeas", { body: { ...body, productId: "0190f5f8-7c20-7000-8000-0000000000ff" } }), "unknown PLM product");
  pfmeaA = ok(await call("qms.engineer", "POST", "pfmeas", { body }), "create");
  assert.equal(pfmeaA.status, "DRAFT");
  assert.deepEqual(pfmeaA.items.map((i) => i.ap), ["H", "M", "L"]);
  await expect(409, call("qms.engineer", "POST", "pfmeas", { body }), "duplicate no+revision");
  await expect(403, call("qms.inspector", "GET", "pfmeas"), "inspector cannot read");
  const list = ok(await call("qms.viewer", "GET", `pfmeas?status=DRAFT&productId=${PRODUCT}`), "viewer list");
  assert.ok(list.some((p) => p.id === pfmeaA.id));
  await expect(400, call("qms.viewer", "GET", "pfmeas?status=BOGUS"), "bad status filter");
});

await step("PFMEA: AP=H 권고조치 없으면 승인 422(행 나열) → 변경 요청·수정·재승인", async () => {
  let r = await flow.submit("pfmeas", "qms.engineer", pfmeaA);
  await expect(409, call("qms.engineer", "PATCH", `pfmeas/${r.id}`, { version: r.version, body: { title: "x" } }), "no edit while IN_REVIEW");
  r = await flow.review("pfmeas", "qms.reviewer", r);
  assert.match(detail(await expect(422, flow.activate("pfmeas", "qms.approver", r), "AP=H without action")), /R01/);
  r = await flow.review("pfmeas", "qms.reviewer", r, "CHANGES_REQUESTED");
  assert.equal(r.status, "DRAFT");
  await expect(409, call("qms.engineer", "PATCH", `pfmeas/${r.id}`, { version: r.version - 1, body: { title: "x" } }), "stale version");
  r = ok(await call("qms.engineer", "PATCH", `pfmeas/${r.id}`, { version: r.version, body: { items: [row("R01", 9, 8, 7, { recommendedAction: "스텐실 교체 주기 단축", characteristicCode: DIM }), row("R02", 8, 4, 5), row("R03", 2, 2, 2)] } }), "patch");
  assert.equal(r.items[0].ap, "H");
  r = await flow.submit("pfmeas", "qms.engineer", r);
  r = await flow.review("pfmeas", "qms.reviewer", r);
  await expect(409, flow.activate("pfmeas", "qms.approver", { ...r, version: r.version - 1 }), "stale activate");
  pfmeaA = ok(await flow.activate("pfmeas", "qms.approver", r), "activate");
  assert.equal(pfmeaA.status, "ACTIVE");
  assert.equal(pfmeaA.approvedBy, "sub-qms.approver");
});

await step("직무분리: 작성자 본인의 검토·승인 403", async () => {
  const body = { pfmeaNo: `PFS-${run}`, revision: "A", title: "SoD", productId: PRODUCT, items: [row("R01", 2, 2, 2)] };
  let r = ok(await call("qms.allrounder", "POST", "pfmeas", { body }), "create by allrounder");
  r = await flow.submit("pfmeas", "qms.allrounder", r);
  await expect(403, call("qms.allrounder", "POST", `pfmeas/${r.id}/review`, { version: r.version, body: { result: "APPROVED", comment: "자기 검토" } }), "self review");
  r = await flow.review("pfmeas", "qms.reviewer", r);
  await expect(403, flow.activate("pfmeas", "qms.allrounder", r), "self approval");
  await expect(403, flow.activate("pfmeas", "qms.engineer", r), "engineer role cannot approve");
  assert.equal(ok(await flow.activate("pfmeas", "qms.approver", r), "other approver").status, "ACTIVE");
});

await step("PFMEA 새 리비전 승인 시 이전 ACTIVE는 SUPERSEDED", async () => {
  pfmeaB = ok(await call("qms.engineer", "POST", "pfmeas", { body: { pfmeaNo: `PF-${run}`, revision: "B", title: "SMT 공정 PFMEA Rev.B", productId: PRODUCT, items: [row("R01", 9, 8, 7, { recommendedAction: "SPI 전수 검사" }), row("R02", 8, 4, 5), row("R03", 2, 2, 2)] } }), "create B");
  assert.equal(ok(await call("qms.viewer", "GET", `pfmeas/${pfmeaA.id}`), "get A").status, "ACTIVE", "A stays ACTIVE until B is approved");
  pfmeaB = await activateAll("pfmeas", pfmeaB);
  assert.equal(pfmeaB.status, "ACTIVE");
  assert.equal(ok(await call("qms.viewer", "GET", `pfmeas/${pfmeaA.id}`), "get A").status, "SUPERSEDED");
});

await step("관리계획: PFMEA 연결 규칙(ACTIVE·같은 제품·행 존재)과 입력 검증", async () => {
  const item = (code, extra = {}) => ({ characteristicCode: code, name: code, processStep: "SMT 인쇄", method: "SPI", sampleSize: "5", frequency: "Lot당", reactionPlan: "라인 정지", ...extra });
  const base = { planNo: `CP-${run}`, revision: "A", phase: "PRE_LAUNCH", productId: PRODUCT, items: [item(DIM, { specialCharacteristic: "CC", pfmeaRowId: "R01" }), item(OKC)] };
  await expect(400, call("qms.engineer", "POST", "control-plans", { body: { ...base, phase: "MASS" } }), "bad phase");
  await expect(400, call("qms.engineer", "POST", "control-plans", { body: { ...base, items: [item(DIM, { specialCharacteristic: "XX" })] } }), "bad special characteristic");
  await expect(422, call("qms.engineer", "POST", "control-plans", { body: { ...base, pfmeaId: pfmeaA.id } }), "superseded pfmea");
  await expect(422, call("qms.engineer", "POST", "control-plans", { body: { ...base, pfmeaId: ok(await call("qms.engineer", "POST", "pfmeas", { body: { pfmeaNo: `PFD-${run}`, revision: "A", title: "초안", productId: PRODUCT, items: [row("R01", 1, 1, 1)] } }), "draft pfmea").id } }), "draft pfmea");
  await expect(422, call("qms.engineer", "POST", "control-plans", { body: { ...base, pfmeaId: pfmeaB.id, items: [item(DIM, { pfmeaRowId: "R99" })] } }), "pfmea row missing");
  await expect(422, call("qms.engineer", "POST", "control-plans", { body: base }), "pfmeaRowId without pfmeaId");
  await expect(422, call("qms.engineer", "POST", "control-plans", { body: { ...base, pfmeaId: pfmeaB.id, items: [item(DIM), item(DIM)] } }), "duplicate characteristic");
  planA = ok(await call("qms.engineer", "POST", "control-plans", { body: { ...base, pfmeaId: pfmeaB.id } }), "create");
  assert.equal(planA.status, "DRAFT");
  await expect(409, call("qms.engineer", "POST", "control-plans", { body: { ...base, pfmeaId: pfmeaB.id } }), "duplicate planNo+revision");
  await expect(403, call("qms.reviewer", "POST", "control-plans", { body: { ...base, revision: "Z" } }), "reviewer cannot create");
});

await step("관리계획 승인: 검사기준 특성 누락 422(코드 나열) → 검사기준 추가 후 승인", async () => {
  let r = await flow.submit("control-plans", "qms.engineer", planA);
  r = await flow.review("control-plans", "qms.reviewer", r);
  await expect(403, flow.activate("control-plans", "qms.engineer", r), "engineer cannot approve");
  let msg = detail(await expect(422, flow.activate("control-plans", "qms.approver", r), "no spec at all"));
  assert.ok(msg.includes(DIM) && msg.includes(OKC), msg);
  await activeSpec(`SPC-A-${run}`, [{ code: DIM, name: "치수", valueType: "NUMERIC", required: true, lowerSpecLimit: "9.5", upperSpecLimit: "10.5", unit: "mm" }]);
  msg = detail(await expect(422, flow.activate("control-plans", "qms.approver", r), "only DIM covered"));
  assert.ok(msg.includes(OKC) && !msg.includes(DIM), msg);
  await activeSpec(`SPC-B-${run}`, [{ code: OKC, name: "외관", valueType: "BOOLEAN", required: true }]);
  planA = ok(await flow.activate("control-plans", "qms.approver", r), "activate");
  assert.equal(planA.status, "ACTIVE");
});

await step("관리계획 새 리비전 승인 시 이전 ACTIVE는 SUPERSEDED, SUPERSEDED 계획으로 FAI 생성 422", async () => {
  planB = ok(await call("qms.engineer", "POST", "control-plans", { body: { planNo: `CP-${run}`, revision: "B", phase: "PRODUCTION", productId: PRODUCT, pfmeaId: pfmeaB.id, items: planA.items } }), "create B");
  planB = await activateAll("control-plans", planB);
  assert.equal(planB.status, "ACTIVE");
  assert.equal(ok(await call("qms.viewer", "GET", `control-plans/${planA.id}`), "get A").status, "SUPERSEDED");
  await expect(422, call("qms.engineer", "POST", "first-article-inspections", { body: { faiNo: `FAI-X-${run}`, controlPlanId: planA.id, reason: "NEW_PART" } }), "superseded plan");
});

await step("FAI 생성: 스냅샷·입력 검증·권한", async () => {
  const body = { faiNo: `FAI-1-${run}`, controlPlanId: planB.id, reason: "NEW_PART" };
  await expect(400, call("qms.engineer", "POST", "first-article-inspections", { body: { ...body, reason: "OTHER" } }), "bad reason");
  await expect(403, call("qms.inspector", "POST", "first-article-inspections", { body }), "inspector cannot create");
  await expect(404, call("qms.engineer", "POST", "first-article-inspections", { body: { ...body, controlPlanId: crypto.randomUUID() } }), "unknown plan");
  fai1 = ok(await call("qms.engineer", "POST", "first-article-inspections", { body }), "create");
  assert.equal(fai1.status, "DRAFT");
  assert.equal(fai1.snapshot.controlPlan.revision, "B");
  const dim = fai1.snapshot.characteristics.find((c) => c.characteristicCode === DIM);
  assert.deepEqual([dim.spec.lowerSpecLimit, dim.spec.upperSpecLimit, dim.specialCharacteristic], ["9.5", "10.5", "CC"]);
  await expect(409, call("qms.engineer", "POST", "first-article-inspections", { body }), "duplicate faiNo");
});

await step("FAI 측정: 서버 판정, 재입력은 최신 값, 값 종류·특성 검증, 미측정 제출 422", async () => {
  const m = (user, v, body) => call(user, "POST", `first-article-inspections/${fai1.id}/measurements`, { version: v, body });
  await expect(403, m("qms.viewer", fai1.version, { characteristicCode: DIM, numericValue: "10" }), "viewer cannot measure");
  await expect(400, m("qms.inspector", fai1.version, { characteristicCode: DIM, numericValue: "1e3" }), "bad decimal");
  await expect(422, m("qms.inspector", fai1.version, { characteristicCode: DIM, textValue: "10" }), "wrong value kind");
  await expect(422, m("qms.inspector", fai1.version, { characteristicCode: "NOPE", numericValue: "10" }), "unknown characteristic");
  fai1 = ok(await m("qms.inspector", fai1.version, { characteristicCode: DIM, numericValue: "10.0" }), "measure PASS");
  assert.equal(fai1.measurements.find((x) => x.characteristicCode === DIM).result, "PASS");
  await expect(409, m("qms.inspector", fai1.version - 1, { characteristicCode: DIM, numericValue: "10.0" }), "stale version");
  fai1 = ok(await m("qms.engineer", fai1.version, { characteristicCode: DIM, numericValue: "11" }), "re-measure FAIL");
  assert.equal(fai1.measurements.length, 1);
  assert.equal(fai1.measurements[0].result, "FAIL");
  assert.match(detail(await expect(422, call("qms.engineer", "POST", `first-article-inspections/${fai1.id}/submit`, { version: fai1.version, body: {} }), "submit with unmeasured")), new RegExp(OKC));
  fai1 = ok(await m("qms.inspector", fai1.version, { characteristicCode: OKC, booleanValue: true }), "measure bool");
  assert.equal(fai1.measurements.find((x) => x.characteristicCode === OKC).result, "PASS");
});

await step("FAI 불합격: NCR·증빙 검증, 제출 후 측정 409, 승인 422, 사유 필수 반려", async () => {
  const sub = (body) => call("qms.engineer", "POST", `first-article-inspections/${fai1.id}/submit`, { version: fai1.version, body });
  await expect(422, sub({ ncrId: crypto.randomUUID() }), "unknown ncr");
  await expect(400, sub({ evidenceUri: "ftp://example.com/fai.pdf" }), "non-http evidence");
  await expect(400, sub({ evidenceUri: "example.com/fai.pdf" }), "evidence without protocol");
  ncr = ok(await call("qms.engineer", "POST", "nonconformances", { body: { sourceType: "PROCESS", severity: "MAJOR", description: "초도품 치수 초과", affectedReference: { sourceSystem: "MES", referenceType: "FAI", referenceId: `FAI-1-${run}` } } }), "ncr");
  const otherNcr = ok(await call("qms.engineer", "POST", "nonconformances", { company: "2000", body: { sourceType: "PROCESS", severity: "MINOR", description: "타사 NCR", affectedReference: { sourceSystem: "MES", referenceType: "FAI", referenceId: `X-${run}` } } }), "other company ncr");
  await expect(422, sub({ ncrId: otherNcr.id }), "other company ncr");
  fai1 = ok(await sub({ ncrId: ncr.id, evidenceUri: "https://files.example.com/fai-1.pdf" }), "submit");
  assert.equal(fai1.status, "SUBMITTED");
  assert.equal(fai1.ncrId, ncr.id);
  await expect(409, call("qms.inspector", "POST", `first-article-inspections/${fai1.id}/measurements`, { version: fai1.version, body: { characteristicCode: DIM, numericValue: "10" } }), "measure after submit");
  await expect(403, call("qms.engineer", "POST", `first-article-inspections/${fai1.id}/approve`, { version: fai1.version }), "engineer cannot approve");
  assert.match(detail(await expect(422, call("qms.approver", "POST", `first-article-inspections/${fai1.id}/approve`, { version: fai1.version }), "approve with FAIL")), new RegExp(DIM));
  await expect(400, call("qms.approver", "POST", `first-article-inspections/${fai1.id}/reject`, { version: fai1.version, body: {} }), "reject needs reason");
  fai1 = ok(await call("qms.approver", "POST", `first-article-inspections/${fai1.id}/reject`, { version: fai1.version, body: { reason: "치수 상한 초과, 금형 보정 후 재검사" } }), "reject");
  assert.deepEqual([fai1.status, fai1.rejectReason, fai1.decidedBy], ["REJECTED", "치수 상한 초과, 금형 보정 후 재검사", "sub-qms.approver"]);
  await expect(409, call("qms.approver", "POST", `first-article-inspections/${fai1.id}/approve`, { version: fai1.version }), "approve after reject");
});

await step("FAI 전부 합격: NCR 연결 422(불합격 없음), 작성자 승인·반려 403, 타 승인자 승인", async () => {
  fai2 = ok(await call("qms.allrounder", "POST", "first-article-inspections", { body: { faiNo: `FAI-2-${run}`, controlPlanId: planB.id, reason: "PROCESS_CHANGE" } }), "create");
  fai2 = ok(await call("qms.allrounder", "POST", `first-article-inspections/${fai2.id}/measurements`, { version: fai2.version, body: { characteristicCode: DIM, numericValue: "10.5" } }), "DIM at limit");
  fai2 = ok(await call("qms.allrounder", "POST", `first-article-inspections/${fai2.id}/measurements`, { version: fai2.version, body: { characteristicCode: OKC, booleanValue: true } }), "OK");
  assert.ok(fai2.measurements.every((x) => x.result === "PASS"));
  await expect(422, call("qms.allrounder", "POST", `first-article-inspections/${fai2.id}/submit`, { version: fai2.version, body: { ncrId: ncr.id } }), "ncr without failure");
  fai2 = ok(await call("qms.allrounder", "POST", `first-article-inspections/${fai2.id}/submit`, { version: fai2.version, body: { evidenceUri: "http://files.example.com/fai-2.pdf" } }), "submit");
  await expect(403, call("qms.allrounder", "POST", `first-article-inspections/${fai2.id}/approve`, { version: fai2.version }), "self approval");
  await expect(403, call("qms.allrounder", "POST", `first-article-inspections/${fai2.id}/reject`, { version: fai2.version, body: { reason: "자기 반려" } }), "self rejection (DEC-040)");
  await expect(409, call("qms.approver", "POST", `first-article-inspections/${fai2.id}/approve`, { version: fai2.version - 1 }), "stale version");
  fai2 = ok(await call("qms.approver", "POST", `first-article-inspections/${fai2.id}/approve`, { version: fai2.version }), "approve");
  assert.deepEqual([fai2.status, fai2.decidedBy], ["APPROVED", "sub-qms.approver"]);
  const list = ok(await call("qms.viewer", "GET", `first-article-inspections?status=APPROVED&controlPlanId=${planB.id}`), "list");
  assert.ok(list.some((f) => f.id === fai2.id) && !list.some((f) => f.id === fai1.id));
});

await step("타사 조회·변경은 404, 헤더 누락 400", async () => {
  for (const [path, id] of [["pfmeas", pfmeaB.id], ["control-plans", planB.id], ["first-article-inspections", fai2.id]]) {
    await expect(404, call("qms.viewer", "GET", `${path}/${id}`, { company: "2000" }), `other company GET ${path}`);
    assert.ok(!ok(await call("qms.viewer", "GET", path, { company: "2000" }), `other company list ${path}`).some((r) => r.id === id));
  }
  await expect(404, call("qms.approver", "POST", `pfmeas/${pfmeaB.id}/activate`, { company: "2000", version: pfmeaB.version }), "other company activate");
  await expect(404, call("qms.engineer", "POST", "first-article-inspections", { company: "2000", body: { faiNo: `FAI-O-${run}`, controlPlanId: planB.id, reason: "NEW_PART" } }), "other company plan");
  await expect(400, call("qms.engineer", "PATCH", `pfmeas/${pfmeaB.id}`, { body: { title: "x" } }), "missing if-match-version");
  await expect(400, call("qms.viewer", "GET", "pfmeas/not-a-uuid"), "bad id");
});

console.log(`\nP8 E2E PASS ${passed}`);
