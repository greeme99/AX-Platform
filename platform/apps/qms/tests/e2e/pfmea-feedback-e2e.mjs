// PFMEA 불량·NCR 피드백(DEC-QMS-WEB-054-3): 참조 연결 검증·중복·권한과 최근 NCR 건수 집계·발생도 재검토 제안을 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
// productId가 PLM 검증을 타므로 Mock PLM 연계 API(4071)에서 돌린다: QMS_API=http://127.0.0.1:4071/api/v1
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
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const PRODUCT = "0190f5f8-7c20-7000-8000-00000000a001"; // Mock PLM 활성 제품 PCB-A100
const E = "qms.engineer";
const D1 = `PFB-${run}`; const D2 = `PFC-${run}`; const D3 = `PFX-${run}`;
const row = (rowId, severity, occurrence, detection, extra = {}) => ({ rowId, processStep: "SMT 인쇄", failureMode: "납량 부족", effect: "접합 불량", severity, cause: "스텐실 마모", occurrence, detection, ...extra });
const link = (id, body, user = E) => call(user, "POST", `pfmeas/${id}/row-links`, { body });
const ncr = async (defectCodes, tag) => ok(await call(E, "POST", "nonconformances", { body: { sourceType: "PROCESS", severity: "MAJOR", description: `${tag} ${run}`, affectedReference: { sourceSystem: "MES", referenceType: "LOT", referenceId: `L-${tag}-${run}` }, ...(defectCodes.length ? { defectCodes } : {}) } }), `ncr ${tag}`);

let pfmea; let n1; let n4;
await step("연결 등록: 활성 PFMEA·행·불량 코드·NCR 검증, 중복 409, 권한", async () => {
  for (const [code, name] of [[D1, "납땜 브리지"], [D2, "부품 누락"], [D3, "미사용 코드"]]) ok(await call(E, "POST", "defect-catalog", { body: { kind: "DEFECT", code, name } }), `catalog ${code}`);
  const items = [row("R01", 9, 8, 7, { recommendedAction: "스텐실 교체 주기 단축" }), row("R02", 8, 5, 5, { recommendedAction: "SPI 전수 검사" }), row("R03", 2, 2, 2)];
  const draft = ok(await call(E, "POST", "pfmeas", { body: { pfmeaNo: `PF-${run}`, revision: "A", title: "피드백 PFMEA", productId: PRODUCT, items } }), "create");
  await expect(409, link(draft.id, { rowId: "R01", defectCode: D1 }), "draft pfmea");
  let r = ok(await call(E, "POST", `pfmeas/${draft.id}/submit`, { version: draft.version }), "submit");
  r = ok(await call("qms.reviewer", "POST", `pfmeas/${r.id}/review`, { version: r.version, body: { result: "APPROVED", comment: "검토" } }), "review");
  pfmea = ok(await call("qms.approver", "POST", `pfmeas/${r.id}/activate`, { version: r.version }), "activate");
  n1 = await ncr([D1], "N1"); await ncr([D1], "N2"); await ncr([D1, D2], "N3"); n4 = await ncr([], "N4");
  await expect(422, link(pfmea.id, { rowId: "R01" }), "neither code nor ncr");
  await expect(400, link(pfmea.id, { rowId: "X1", defectCode: D1 }), "bad rowId format");
  await expect(400, link(pfmea.id, { rowId: "R01", defectCode: "bad code!" }), "bad code format");
  await expect(400, link(pfmea.id, { rowId: "R01", ncrId: "not-a-uuid" }), "bad ncr uuid");
  await expect(422, link(pfmea.id, { rowId: "R09", defectCode: D1 }), "row not in pfmea");
  await expect(422, link(pfmea.id, { rowId: "R01", defectCode: `NOPE-${run}` }), "unknown code");
  await expect(422, link(pfmea.id, { rowId: "R01", ncrId: crypto.randomUUID() }), "unknown ncr");
  await expect(404, link(crypto.randomUUID(), { rowId: "R01", defectCode: D1 }), "unknown pfmea");
  for (const user of ["qms.viewer", "qms.reviewer", "qms.approver"]) await expect(403, link(pfmea.id, { rowId: "R01", defectCode: D1 }, user), `${user} cannot link`);
  const l = ok(await link(pfmea.id, { rowId: "R01", defectCode: D1, note: "납땜 브리지 다발" }), "link R01/D1");
  assert.equal(l.rowId, "R01"); assert.equal(l.createdBy, "sub-qms.engineer");
  await expect(409, link(pfmea.id, { rowId: "R01", defectCode: D1 }), "duplicate link");
  ok(await link(pfmea.id, { rowId: "R01", ncrId: n1.id }), "same row, ncr link is a different link");
  const list = ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/row-links?rowId=R01`), "list");
  assert.equal(list.length, 2);
  assert.equal(ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/row-links?rowId=R02`), "list R02").length, 0);
});

await step("피드백 집계: 코드·NCR 중복 없이 센다, 임계 건수로 재검토 제안", async () => {
  ok(await link(pfmea.id, { rowId: "R02", ncrId: n4.id }), "link R02/N4");
  ok(await link(pfmea.id, { rowId: "R03", defectCode: D3 }), "link R03/D3 (no NCR uses it)");
  const f = ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/feedback`), "feedback");
  assert.equal(f.days, 90); assert.equal(f.minCount, 3);
  const by = Object.fromEntries(f.rows.map((x) => [x.rowId, x]));
  assert.equal(by.R01.observedNcrCount, 3, "N1,N2,N3 via D1; N1 linked by id is not double counted");
  assert.equal(by.R01.reviewSuggested, true); assert.deepEqual(by.R01.linkedDefectCodes, [D1]); assert.deepEqual(by.R01.linkedNcrIds, [n1.id]);
  assert.equal(by.R02.observedNcrCount, 1); assert.equal(by.R02.reviewSuggested, false);
  assert.equal(by.R03.observedNcrCount, 0);
  assert.deepEqual(f.rows.map((x) => x.rowId), ["R01", "R02", "R03"], "count desc");
  assert.deepEqual(f.summary, { total: 3, linkedRows: 3, reviewSuggested: 1 });
  const strict = ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/feedback?minCount=4`), "minCount 4");
  assert.equal(strict.summary.reviewSuggested, 0);
  const loose = ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/feedback?minCount=1&days=30`), "minCount 1");
  assert.equal(loose.rows.filter((x) => x.reviewSuggested).map((x) => x.rowId).join(), "R01,R02");
  assert.equal(loose.days, 30);
});

await step("입력 검증·권한·미등록", async () => {
  for (const q of ["days=0", "days=367", "days=abc", "minCount=0", "minCount=1001"]) await expect(400, call("qms.viewer", "GET", `pfmeas/${pfmea.id}/feedback?${q}`), q);
  await expect(403, call("qms.inspector", "GET", `pfmeas/${pfmea.id}/feedback`), "inspector feedback");
  await expect(403, call("qms.inspector", "GET", `pfmeas/${pfmea.id}/row-links`), "inspector links");
  await expect(404, call("qms.viewer", "GET", `pfmeas/${crypto.randomUUID()}/feedback`), "unknown feedback");
  await expect(404, call("qms.viewer", "GET", `pfmeas/${crypto.randomUUID()}/row-links`), "unknown links");
  await expect(400, call("qms.viewer", "GET", `pfmeas/${pfmea.id}/row-links?rowId=bad`), "bad rowId filter");
});

await step("현장 고장·신뢰성 시험 고장을 근거 합계에 더한다(연결된 불량 코드만)", async () => {
  ok(await link(pfmea.id, { rowId: "R03", defectCode: D2 }), "link R03/D2 (R03 has D3 too)");
  const before = Object.fromEntries(ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/feedback?minCount=3`), "before").rows.map((x) => [x.rowId, x]));
  assert.equal(before.R03.observedNcrCount, 1, "N3 carries D2"); assert.equal(before.R03.evidenceCount, 1); assert.equal(before.R03.reviewSuggested, false);
  const ff = (code, n) => post_ff(code, n);
  async function post_ff(code, n) { return ok(await call(E, "POST", "reliability/field-failures", { body: { productId: PRODUCT, serialNo: `FB-${run}-${n}`, failedAt: new Date(Date.now() - 86_400_000).toISOString(), operatingHours: 500 + n, defectCode: code } }), `field ${n}`); }
  await ff(D2, 1); await ff(D2, 2); await ff(D3, 3); // D3는 R03에만 연결, D2는 R03 연결
  const plan = ok(await call(E, "POST", "reliability-plans", { body: { planNo: `FBP-${run}`, revision: "A", productId: PRODUCT, items: [{ itemNo: "T01", testType: "ORT", name: "고온 고습", condition: "85C/85%RH", intervalDays: 30, sampleSize: 20, allowedFailures: 5 }] } }), "plan");
  const sub = ok(await call(E, "POST", `reliability-plans/${plan.id}/submit`, { version: plan.version }), "plan submit");
  ok(await call("qms.approver", "POST", `reliability-plans/${plan.id}/approve`, { version: sub.version }), "plan approve");
  ok(await call(E, "POST", `reliability-plans/${plan.id}/results`, { body: { itemNo: "T01", sampleSize: 20, failures: [{ defectCode: D2, count: 2 }] } }), "test result (pass, 2 failures)");
  const after = Object.fromEntries(ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/feedback?minCount=3`), "after").rows.map((x) => [x.rowId, x]));
  assert.equal(after.R03.observedNcrCount, 1); assert.equal(after.R03.fieldFailureCount, 3, "D2 x2 + D3 x1"); assert.equal(after.R03.reliabilityFailureCount, 2, "D2 test failures");
  assert.equal(after.R03.evidenceCount, 6); assert.equal(after.R03.reviewSuggested, true);
  assert.equal(after.R01.fieldFailureCount, 0, "R01 links D1 only"); assert.equal(after.R01.evidenceCount, after.R01.observedNcrCount);
  assert.equal(after.R02.fieldFailureCount, 0, "R02 has no linked code");
  assert.equal(ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/feedback?minCount=7`), "strict").rows.filter((x) => x.reviewSuggested).length, 0);
});

console.log(`pfmea feedback e2e: ${passed}/4 passed`);
