// P12 제품 신뢰성 보증(시험 계획·결과·주기·Pareto)을 실 PostgreSQL·OIDC 모드 API로 검증한다(DEC-QMS-WEB-038). 실행 방법은 tests/e2e/README.md.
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
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const PRODUCT = "0190f5f8-7c20-7000-8000-00000000a001"; // Mock PLM 활성 제품 PCB-A100
const DAY = 86_400_000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const D1 = `RF-A-${run}`, D2 = `RF-B-${run}`, DOFF = `RF-OFF-${run}`;
const item = (itemNo, extra = {}) => ({ itemNo, testType: "ORT", name: "고온 고습 시험", condition: "85C/85%RH 500h", intervalDays: 30, sampleSize: 10, allowedFailures: 1, ...extra });
const planBody = (revision, items) => ({ planNo: `RP-${run}`, revision, productId: PRODUCT, items });
const post = (base, user, r, action, body) => call(user, "POST", `${base}/${r.id}/${action}`, { version: r.version, body });
// 계획을 작성자가 제출하고 승인자가 승인한다.
async function activate(plan) {
  const sub = ok(await post("reliability-plans", "qms.engineer", plan, "submit"), "submit");
  return ok(await post("reliability-plans", "qms.approver", sub, "approve"), "approve");
}
let planA, planB, ncrId, d1, doff;

await step("불량 코드 준비(활성 2·비활성 1)", async () => {
  d1 = ok(await call("qms.engineer", "POST", "defect-catalog", { body: { kind: "DEFECT", code: D1, name: "솔더 크랙" } }), "d1");
  ok(await call("qms.engineer", "POST", "defect-catalog", { body: { kind: "DEFECT", code: D2, name: "커넥터 접촉 불량" } }), "d2");
  doff = ok(await call("qms.engineer", "POST", "defect-catalog", { body: { kind: "DEFECT", code: DOFF, name: "폐지 코드" } }), "doff");
  ok(await call("qms.engineer", "PATCH", `defect-catalog/${doff.id}`, { body: { active: false }, version: doff.version }), "deactivate");
});

await step("계획 생성: 입력 검증·권한·PLM 제품·중복", async () => {
  const body = planBody("A", [item("T01"), item("T02", { testType: "LIFE", name: "수명 시험", intervalDays: 1, allowedFailures: 0 })]);
  await expect(403, call("qms.approver", "POST", "reliability-plans", { body }), "approver cannot create");
  await expect(403, call("qms.inspector", "POST", "reliability-plans", { body }), "inspector cannot create");
  await expect(400, call("qms.engineer", "POST", "reliability-plans", { body: planBody("A", [item("T01", { intervalDays: 0 })]) }), "intervalDays 0");
  await expect(400, call("qms.engineer", "POST", "reliability-plans", { body: planBody("A", [item("T01", { intervalDays: 3651 })]) }), "intervalDays 3651");
  await expect(400, call("qms.engineer", "POST", "reliability-plans", { body: planBody("A", [item("T01", { sampleSize: 0 })]) }), "sampleSize 0");
  await expect(400, call("qms.engineer", "POST", "reliability-plans", { body: planBody("A", [item("T01", { allowedFailures: -1 })]) }), "allowedFailures -1");
  await expect(400, call("qms.engineer", "POST", "reliability-plans", { body: planBody("A", [item("T01", { testType: "BURN" })]) }), "bad testType");
  await expect(422, call("qms.engineer", "POST", "reliability-plans", { body: planBody("A", [item("T01"), item("T01")]) }), "dup itemNo");
  await expect(422, call("qms.engineer", "POST", "reliability-plans", { body: { ...body, productId: "0190f5f8-7c20-7000-8000-0000000000ff" } }), "unknown PLM product");
  planA = ok(await call("qms.engineer", "POST", "reliability-plans", { body }), "create");
  assert.equal(planA.status, "DRAFT");
  await expect(409, call("qms.engineer", "POST", "reliability-plans", { body }), "duplicate no+revision");
  await expect(400, call("qms.viewer", "GET", "reliability-plans?status=BOGUS"), "bad status filter");
});

await step("DRAFT 계획 결과 등록 409", async () => {
  await expect(409, call("qms.inspector", "POST", `reliability-plans/${planA.id}/results`, { body: { itemNo: "T01", sampleSize: 10, failures: [] } }), "result on DRAFT");
});

await step("제출→작성자 승인 403→승인자 승인 ACTIVE", async () => {
  planA = ok(await post("reliability-plans", "qms.engineer", planA, "submit"), "submit");
  assert.equal(planA.status, "PENDING_APPROVAL");
  await expect(409, call("qms.engineer", "PATCH", `reliability-plans/${planA.id}`, { version: planA.version, body: { items: [item("T01")] } }), "no edit while pending");
  await expect(403, call("qms.engineer", "POST", `reliability-plans/${planA.id}/approve`, { version: planA.version }), "engineer cannot approve");
  await expect(409, call("qms.approver", "POST", `reliability-plans/${planA.id}/approve`, { version: planA.version + 5 }), "version conflict");
  // 작성자(allrounder)가 본인 계획 승인은 403: 별도 계획으로 확인
  const own = ok(await call("qms.allrounder", "POST", "reliability-plans", { body: { ...planBody("SELF", [item("T01")]), planNo: `RP-SELF-${run}` } }), "own plan");
  const ownSub = ok(await post("reliability-plans", "qms.allrounder", own, "submit"), "own submit");
  await expect(403, post("reliability-plans", "qms.allrounder", ownSub, "approve"), "self approval");
  const rej = ok(await post("reliability-plans", "qms.approver", ownSub, "reject", { reason: "시험 조건 재검토" }), "reject");
  assert.equal(rej.status, "REJECTED");
  planA = ok(await post("reliability-plans", "qms.approver", planA, "approve"), "approve");
  assert.equal(planA.status, "ACTIVE");
  assert.ok(planA.approvedAt && planA.approvedBy);
});

await step("개정 B 승인 시 A SUPERSEDED, 같은 제품 ACTIVE 1개", async () => {
  planB = ok(await call("qms.engineer", "POST", "reliability-plans", { body: planBody("B", [item("T01"), item("T02", { intervalDays: 365 })]) }), "create B");
  planB = await activate(planB);
  assert.equal(planB.status, "ACTIVE");
  assert.equal(ok(await call("qms.viewer", "GET", `reliability-plans/${planA.id}`), "get A").status, "SUPERSEDED");
  const active = ok(await call("qms.viewer", "GET", `reliability-plans?status=ACTIVE&productId=${PRODUCT}`), "active list").filter((p) => p.planNo === `RP-${run}`);
  assert.deepEqual(active.map((p) => p.id), [planB.id]);
  await expect(409, call("qms.inspector", "POST", `reliability-plans/${planA.id}/results`, { body: { itemNo: "T01", sampleSize: 10, failures: [] } }), "result on SUPERSEDED");
});

await step("결과 PASS(허용 고장 수 = 합격, NCR 없음)", async () => {
  const r = ok(await call("qms.inspector", "POST", `reliability-plans/${planB.id}/results`, { body: { itemNo: "T01", sampleSize: 10, failures: [{ defectCode: D1, count: 1 }] } }), "pass");
  assert.equal(r.verdict, "PASS");
  assert.equal(r.totalFailures, 1);
  assert.equal(r.ncrId, null);
  assert.equal(r.itemName, "고온 고습 시험");
  // 추가 전용: 수정·삭제 경로 없음
  assert.ok([404, 405].includes((await call("qms.engineer", "DELETE", `reliability-plans/${planB.id}/results/${r.id}`)).status));
});

await step("결과 FAIL(허용+1 → NCR 생성·연결), NCR 조회로 확인", async () => {
  const r = ok(await call("qms.engineer", "POST", `reliability-plans/${planB.id}/results`, { body: { itemNo: "T01", sampleSize: 10, failures: [{ defectCode: D1, count: 1 }, { defectCode: D2, count: 1 }] } }), "fail");
  assert.equal(r.verdict, "FAIL");
  assert.equal(r.totalFailures, 2);
  assert.match(r.ncrId, /^[0-9a-f-]{36}$/);
  ncrId = r.ncrId;
  const ncr = ok(await call("qms.engineer", "GET", `nonconformances/${ncrId}`), "ncr");
  assert.equal(ncr.sourceType, "RELIABILITY");
  assert.equal(ncr.severity, "MAJOR");
  assert.deepEqual([...ncr.defectCodes].sort(), [D1, D2].sort());
  assert.match(ncr.description, /신뢰성 시험 불합격/);
  assert.equal(ncr.affectedReference.referenceId, PRODUCT);
});

await step("결과 검증: 비활성·미등록 코드 422, 코드 중복·합계>시료 422, 없는 항목 422, 미래 시각 422, 입력 400, 역할 403", async () => {
  const url = `reliability-plans/${planB.id}/results`;
  await expect(422, call("qms.inspector", "POST", url, { body: { itemNo: "T01", sampleSize: 10, failures: [{ defectCode: DOFF, count: 1 }] } }), "inactive code");
  await expect(422, call("qms.inspector", "POST", url, { body: { itemNo: "T01", sampleSize: 10, failures: [{ defectCode: `NOPE-${run}`, count: 1 }] } }), "unknown code");
  await expect(422, call("qms.inspector", "POST", url, { body: { itemNo: "T01", sampleSize: 10, failures: [{ defectCode: D1, count: 1 }, { defectCode: D1, count: 1 }] } }), "repeated code");
  await expect(422, call("qms.inspector", "POST", url, { body: { itemNo: "T01", sampleSize: 3, failures: [{ defectCode: D1, count: 4 }] } }), "failures > sample");
  await expect(422, call("qms.inspector", "POST", url, { body: { itemNo: "T09", sampleSize: 10, failures: [] } }), "unknown item");
  await expect(422, call("qms.inspector", "POST", url, { body: { itemNo: "T01", sampleSize: 10, failures: [], testedAt: new Date(Date.now() + 2 * DAY).toISOString() } }), "future testedAt");
  await expect(400, call("qms.inspector", "POST", url, { body: { itemNo: "T01", sampleSize: 0, failures: [] } }), "sampleSize 0");
  await expect(400, call("qms.inspector", "POST", url, { body: { itemNo: "T01", sampleSize: 10, failures: [], verdict: "PASS" } }), "client verdict rejected");
  await expect(403, call("qms.viewer", "POST", url, { body: { itemNo: "T01", sampleSize: 10, failures: [] } }), "viewer cannot post");
  await expect(403, call("qms.approver", "POST", url, { body: { itemNo: "T01", sampleSize: 10, failures: [] } }), "approver cannot post");
});

await step("주기: T02(주기 365일)는 OK, T01(30일)은 최근 시험으로 OK, 과거 시험일이면 OVERDUE·due 목록·열람", async () => {
  let p = ok(await call("qms.viewer", "GET", `reliability-plans/${planB.id}`), "get B");
  const t01 = p.items.find((i) => i.itemNo === "T01"), t02 = p.items.find((i) => i.itemNo === "T02");
  assert.equal(t01.dueState, "OK");
  assert.equal(t02.dueState, "OK");
  assert.equal(t02.lastTestedAt, null);
  assert.equal(new Date(t02.nextDueAt).getTime(), new Date(planB.approvedAt).getTime() + 365 * DAY);
  // 새 계획 C(다른 제품 없음 → B를 대체): T01 주기 1일, 과거 시험일 → OVERDUE
  let c = ok(await call("qms.engineer", "POST", "reliability-plans", { body: planBody("C", [item("T01", { intervalDays: 1 }), item("T02", { intervalDays: 30 })]) }), "create C");
  c = await activate(c);
  p = ok(await call("qms.viewer", "GET", `reliability-plans/${c.id}`), "get C");
  assert.equal(p.items[0].dueState, "DUE_SOON"); // 이력 없음: 승인일 + 1일(7일 이내)
  const past = ago(10);
  ok(await call("qms.inspector", "POST", `reliability-plans/${c.id}/results`, { body: { itemNo: "T01", sampleSize: 10, failures: [], testedAt: past } }), "past result");
  ok(await call("qms.inspector", "POST", `reliability-plans/${c.id}/results`, { body: { itemNo: "T02", sampleSize: 10, failures: [], testedAt: ago(25) } }), "past result 2");
  p = ok(await call("qms.inspector", "GET", `reliability-plans/${c.id}`), "inspector reads");
  const a = p.items.find((i) => i.itemNo === "T01"), b = p.items.find((i) => i.itemNo === "T02");
  assert.equal(a.dueState, "OVERDUE");
  assert.equal(new Date(a.lastTestedAt).toISOString(), past);
  assert.equal(b.dueState, "DUE_SOON"); // 25일 전 + 30일 = 5일 후
  const due = ok(await call("qms.viewer", "GET", `reliability-plans/due?productId=${PRODUCT}`), "due");
  const mine = due.filter((d) => d.planId === c.id);
  assert.deepEqual(mine.map((d) => [d.itemNo, d.dueState]), [["T01", "OVERDUE"], ["T02", "DUE_SOON"]]);
  assert.ok(due.every((d) => d.dueState !== "OK"));
  const results = ok(await call("qms.inspector", "GET", `reliability-plans/${c.id}/results`), "results");
  assert.equal(results.length, 2);
  planB = c; // 이후 단계는 ACTIVE 최신 계획 기준
});

await step("고장 모드 Pareto: 코드별 건수 내림차순, 기간 필터, 입력 검증", async () => {
  // 앞서 B에서 D1×2, D2×1이 등록됐다(PASS 1건 D1×1 + FAIL D1×1·D2×1). 한 번 더 D2×2 등록해 D2가 1위가 되게 한다.
  const recent = ok(await call("qms.engineer", "GET", `reliability-plans?status=SUPERSEDED&productId=${PRODUCT}`), "list");
  const b = recent.find((p) => p.planNo === `RP-${run}` && p.revision === "B");
  assert.ok(b, "plan B exists");
  await expect(409, call("qms.inspector", "POST", `reliability-plans/${b.id}/results`, { body: { itemNo: "T01", sampleSize: 10, failures: [{ defectCode: D2, count: 2 }] } }), "B is superseded now");
  ok(await call("qms.inspector", "POST", `reliability-plans/${planB.id}/results`, { body: { itemNo: "T01", sampleSize: 10, failures: [{ defectCode: D2, count: 2 }], testedAt: ago(1) } }), "extra");
  const pa = ok(await call("qms.viewer", "GET", `reliability/failure-pareto?productId=${PRODUCT}&from=${encodeURIComponent(ago(60))}&to=${encodeURIComponent(new Date().toISOString())}`), "pareto");
  const mine = pa.items.filter((i) => [D1, D2].includes(i.defectCode));
  assert.deepEqual(mine, [{ defectCode: D2, count: 3 }, { defectCode: D1, count: 2 }]);
  assert.ok(pa.items.every((i, k) => k === 0 || pa.items[k - 1].count >= i.count));
  assert.equal(pa.totalFailures, pa.items.reduce((s, i) => s + i.count, 0));
  const none = ok(await call("qms.viewer", "GET", `reliability/failure-pareto?productId=${PRODUCT}&from=${encodeURIComponent(new Date(Date.now() + DAY).toISOString())}`), "empty");
  assert.equal(none.items.length, 0);
  await expect(400, call("qms.viewer", "GET", "reliability/failure-pareto?from=not-a-date"), "bad from");
  await expect(400, call("qms.viewer", "GET", "reliability/failure-pareto?productId=x"), "bad productId");
});

await step("타사 격리·열람 역할", async () => {
  await expect(404, call("qms.viewer", "GET", `reliability-plans/${planB.id}`, { company: "2000" }), "other company GET");
  await expect(404, call("qms.viewer", "GET", `reliability-plans/${planB.id}/results`, { company: "2000" }), "other company results");
  await expect(404, call("qms.inspector", "POST", `reliability-plans/${planB.id}/results`, { company: "2000", body: { itemNo: "T01", sampleSize: 10, failures: [] } }), "other company post");
  assert.ok(!ok(await call("qms.viewer", "GET", "reliability-plans", { company: "2000" }), "other list").some((p) => p.planNo === `RP-${run}`));
  assert.ok(!ok(await call("qms.viewer", "GET", "reliability-plans/due", { company: "2000" }), "other due").some((d) => d.planId === planB.id));
  const other = ok(await call("qms.viewer", "GET", `reliability/failure-pareto?productId=${PRODUCT}`, { company: "2000" }), "other pareto");
  assert.ok(!other.items.some((i) => [D1, D2].includes(i.defectCode)));
  await expect(403, call("qms.solo", "POST", "reliability-plans", { body: planBody("Z", [item("T01")]) }), "inspector-only cannot create");
  await expect(200, call("qms.solo", "GET", "reliability-plans"), "inspector reads plans");
});

console.log(`P12 E2E: ${passed} steps passed`);
