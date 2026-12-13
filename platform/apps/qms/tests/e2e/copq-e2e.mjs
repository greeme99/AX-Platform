// 품질비용(COPQ, DEC-QMS-WEB-045)을 실 PostgreSQL·OIDC 모드 API로 검증한다. 실행 방법은 tests/e2e/README.md.
// 제품 단가가 PLM 제품 조회를 타므로 Mock PLM 연계 API(4071)에서 돌린다. 월 마감은 되돌릴 수 없어 실행마다 과거 임의 월(1000~1999년)을 쓴다.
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
const PRODUCT = "0190f5f8-7c20-7000-8000-00000000a004"; // Mock PLM PCB-NEW
const YEAR = 1000 + crypto.randomInt(1000), PERIOD = `${YEAR}-${String(1 + crypto.randomInt(12)).padStart(2, "0")}`;
const SUP = `SUP-${run}`;
const cents = (n) => Math.round(Number(n) * 100);
const seoulMonth = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 7);
const entry = (user, body) => call(user, "POST", "copq/entries", { body: { period: PERIOD, sourceType: "NONE", ...body } });
let manual, cb1, cb2;

await step("단가: 제품·공수 단가 등록, 중복 409·제품 누락 422·열람자 403", async () => {
  ok(await call("qms.engineer", "POST", "copq/rates", { body: { kind: "PRODUCT_UNIT", productId: PRODUCT, amount: 1250.5, effectiveFrom: `${YEAR}-01-01` } }), "unit rate");
  ok(await call("qms.engineer", "POST", "copq/rates", { body: { kind: "LABOR_HOUR", amount: 40000, effectiveFrom: `${YEAR}-01-01` } }), "labor rate");
  await expect(409, call("qms.engineer", "POST", "copq/rates", { body: { kind: "LABOR_HOUR", amount: 1, effectiveFrom: `${YEAR}-01-01` } }), "dup");
  await expect(422, call("qms.engineer", "POST", "copq/rates", { body: { kind: "PRODUCT_UNIT", amount: 1, effectiveFrom: `${YEAR}-01-02` } }), "no product");
  await expect(403, call("qms.viewer", "POST", "copq/rates", { body: { kind: "LABOR_HOUR", amount: 1, effectiveFrom: `${YEAR}-01-03` } }), "viewer");
});

await step("기록: 표준 단가(수량·공수)는 서버 계산, 분류는 요소에서 결정", async () => {
  const scrap = ok(await entry("qms.engineer", { element: "SCRAP", basis: "STANDARD_RATE", quantity: 4, productId: PRODUCT, defectCode: "DC-1", supplierCode: SUP }), "scrap");
  assert.equal(scrap.category, "INTERNAL_FAILURE");
  const rate = ok(await call("qms.engineer", "GET", `copq/rates?productId=${PRODUCT}`), "rates").find((r) => r.id === scrap.rateId);
  assert.equal(cents(scrap.amount), cents(rate.amount) * 4);
  const rework = ok(await entry("qms.engineer", { element: "REWORK", basis: "STANDARD_RATE", hours: 2.5 }), "rework");
  const lrate = ok(await call("qms.engineer", "GET", "copq/rates?kind=LABOR_HOUR"), "lrates").find((r) => r.id === rework.rateId);
  assert.equal(cents(rework.amount), Math.round(cents(lrate.amount) * 2.5));
  manual = ok(await entry("qms.engineer", { element: "INCOMING_INSPECTION", basis: "MANUAL", amount: 30000, memo: "월 수입검사 인건비" }), "manual");
  assert.equal(manual.category, "APPRAISAL");
});

await step("거부: 계산 대상 금액 입력·미래 월·없는 출처 422, 모르는 요소 400", async () => {
  await expect(422, entry("qms.engineer", { element: "REWORK", basis: "STANDARD_RATE", hours: 1, amount: 5 }), "amount+rate");
  await expect(422, call("qms.engineer", "POST", "copq/entries", { body: { period: "2999-01", element: "SCRAP", basis: "MANUAL", amount: 1, sourceType: "NONE" } }), "future");
  await expect(422, entry("qms.engineer", { element: "WARRANTY", basis: "MANUAL", amount: 1, sourceType: "NCR", sourceId: crypto.randomUUID() }), "missing ncr");
  await expect(400, entry("qms.engineer", { element: "COFFEE", basis: "MANUAL", amount: 1 }), "element");
});

await step("출처: 고객 불만 연결 기록은 제품을 이어받고, 추정액 제안 = 수량×현재 단가", async () => {
  const complaint = ok(await call("qms.engineer", "POST", "complaints", { body: { complaintNo: `CQ-${run}`, customerCode: "CUST-1", productId: PRODUCT, description: "필드 불량", quantity: "3", severity: "MAJOR", receivedAt: new Date().toISOString() } }), "complaint");
  const sg = ok(await call("qms.viewer", "GET", `copq/suggestions?sourceType=COMPLAINT&sourceId=${complaint.id}`), "suggest");
  assert.equal(sg.element, "WARRANTY");
  assert.equal(sg.productId, PRODUCT);
  assert.ok(sg.unitRate, "unit rate");
  assert.equal(cents(sg.amount), Math.round(cents(sg.unitRate) * 3));
  const e = ok(await entry("qms.engineer", { element: "WARRANTY", basis: "MANUAL", amount: 15000, sourceType: "COMPLAINT", sourceId: complaint.id }), "warranty");
  assert.equal(e.productId, PRODUCT);
  assert.equal(e.category, "EXTERNAL_FAILURE");
  assert.equal(ok(await call("qms.viewer", "GET", `copq/entries?sourceType=COMPLAINT&sourceId=${complaint.id}`), "by source").length, 1);
});

await step("역분개: -원 금액, 1회만(409), 역분개의 역분개 422", async () => {
  const rev = ok(await call("qms.engineer", "POST", `copq/entries/${manual.id}/reverse`, { body: { reason: "중복 입력" } }), "reverse");
  assert.equal(cents(rev.amount), -cents(manual.amount));
  assert.equal(rev.reversesId, manual.id);
  assert.equal(rev.period, PERIOD);
  await expect(409, call("qms.engineer", "POST", `copq/entries/${manual.id}/reverse`, { body: { reason: "again" } }), "twice");
  await expect(422, call("qms.engineer", "POST", `copq/entries/${rev.id}/reverse`, { body: { reason: "x" } }), "reverse reversal");
});

await step("매출·집계: 월 4분류 합계, COPQ/매출 %, 실패 비용 Pareto", async () => {
  ok(await call("qms.engineer", "PUT", `copq/periods/${PERIOD}/revenue`, { body: { revenue: 10_000_000 } }), "revenue");
  const s = ok(await call("qms.viewer", "GET", `copq/summary?from=${PERIOD}&to=${PERIOD}`), "summary");
  const m = s.months[0];
  const total = ok(await call("qms.viewer", "GET", `copq/entries?period=${PERIOD}`), "entries").reduce((a, e) => a + cents(e.amount), 0);
  assert.equal(cents(m.total), total);
  assert.equal(m.appraisal, 0); // 수동 입력 후 역분개
  assert.equal(m.ratio, Math.round((total / 100 / 10_000_000) * 10000) / 100);
  assert.ok(s.pareto.suppliers.some((p) => p.key === SUP), "supplier pareto");
  assert.ok(s.pareto.defects.some((p) => p.key === "DC-1"), "defect pareto");
});

await step("마감: 엔지니어 403, 그 달 입력한 승인자 403, 진행 중 월 422, 다른 승인자 마감 → 기록·매출 409", async () => {
  ok(await entry("qms.allrounder", { element: "CALIBRATION", basis: "MANUAL", amount: 5000 }), "allrounder entry");
  await expect(403, call("qms.engineer", "POST", `copq/periods/${PERIOD}/close`), "engineer");
  await expect(403, call("qms.allrounder", "POST", `copq/periods/${PERIOD}/close`), "entered");
  await expect(422, call("qms.approver", "POST", `copq/periods/${seoulMonth()}/close`), "current");
  const closed = ok(await call("qms.approver", "POST", `copq/periods/${PERIOD}/close`), "close");
  assert.equal(closed.status, "CLOSED");
  await expect(409, entry("qms.engineer", { element: "SCRAP", basis: "MANUAL", amount: 1 }), "entry after close");
  await expect(409, call("qms.engineer", "PUT", `copq/periods/${PERIOD}/revenue`, { body: { revenue: 1 } }), "revenue after close");
  await expect(409, call("qms.approver", "POST", `copq/periods/${PERIOD}/close`), "close twice");
  assert.equal(ok(await call("qms.viewer", "GET", `copq/summary?from=${PERIOD}&to=${PERIOD}`), "summary").months[0].closed, true);
});

await step("구상: 청구 → 부분 회수 → 초과 422 → 완납 SETTLED, 면제는 다른 승인자만, 평가표 반영", async () => {
  await expect(422, call("qms.engineer", "POST", "copq/chargebacks", { body: { supplierCode: SUP, scarId: crypto.randomUUID(), period: PERIOD, claimedAmount: 1 } }), "missing scar");
  cb1 = ok(await call("qms.engineer", "POST", "copq/chargebacks", { body: { supplierCode: SUP, period: PERIOD, claimedAmount: 500 } }), "cb1");
  cb1 = ok(await call("qms.engineer", "POST", `copq/chargebacks/${cb1.id}/recover`, { version: cb1.version, body: { amount: 200 } }), "recover 200");
  assert.equal(cb1.status, "OPEN");
  await expect(422, call("qms.engineer", "POST", `copq/chargebacks/${cb1.id}/recover`, { version: cb1.version, body: { amount: 400 } }), "over");
  cb1 = ok(await call("qms.engineer", "POST", `copq/chargebacks/${cb1.id}/recover`, { version: cb1.version, body: { amount: 300 } }), "recover 300");
  assert.equal(cb1.status, "SETTLED");
  cb2 = ok(await call("qms.allrounder", "POST", "copq/chargebacks", { body: { supplierCode: SUP, period: PERIOD, claimedAmount: 100 } }), "cb2");
  await expect(403, call("qms.allrounder", "POST", `copq/chargebacks/${cb2.id}/waive`, { version: cb2.version, body: { reason: "x" } }), "self waive");
  cb2 = ok(await call("qms.approver", "POST", `copq/chargebacks/${cb2.id}/waive`, { version: cb2.version, body: { reason: "협력사 합의" } }), "waive");
  assert.equal(cb2.status, "WAIVED");
  const sc = ok(await call("qms.viewer", "GET", `supplier-scorecard?from=${PERIOD}-01T00:00:00Z&to=${PERIOD}-28T00:00:00Z`), "scorecard");
  const row = sc.suppliers.find((r) => r.supplierCode === SUP);
  assert.ok(row && row.copqAmount > 0, `copqAmount ${JSON.stringify(row)}`);
  assert.equal(row.chargebackClaimed, 500); // 면제 제외
  assert.equal(row.chargebackRecovered, 500);
});

await step("마감 월 기록의 역분개는 현재 월에 기록", async () => {
  const scrap = ok(await call("qms.viewer", "GET", `copq/entries?period=${PERIOD}`), "entries").find((e) => e.element === "SCRAP");
  const rev = ok(await call("qms.engineer", "POST", `copq/entries/${scrap.id}/reverse`, { body: { reason: "단가 오류" } }), "reverse closed");
  assert.equal(rev.period, seoulMonth());
});

console.log(`copq-e2e: ${passed} steps passed (period ${PERIOD})`);
