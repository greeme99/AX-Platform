// PFMEA 조치 추적(DEC-QMS-WEB-054-2): 조치 등록 검증·권한·완료 재평가(잔여 RPN/AP)·동시 완료·취소·위험 조회 반영을 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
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
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const E = "qms.engineer";
const row = (rowId, severity, occurrence, detection, extra = {}) => ({ rowId, processStep: "SMT 인쇄", failureMode: "납량 부족", effect: "접합 불량", severity, cause: "스텐실 마모", occurrence, detection, ...extra });
const create = (id, body, user = E) => call(user, "POST", `pfmeas/${id}/actions`, { body });
const done = (a, body, version = a.version, user = E) => call(user, "POST", `pfmea-actions/${a.id}/complete`, { body, version });
const evidence = "https://evidence.example.com/pfmea/stencil-change.pdf";

let draft; let pfmea; let act;
await step("등록: DRAFT PFMEA 409·행/기한/입력 검증·권한", async () => {
  const items = [row("R01", 9, 8, 7, { recommendedAction: "스텐실 교체 주기 단축" }), row("R02", 8, 5, 5, { recommendedAction: "SPI 전수 검사" }), row("R03", 2, 2, 2)];
  draft = ok(await call(E, "POST", "pfmeas", { body: { pfmeaNo: `PA-${run}`, revision: "A", title: "조치 추적 PFMEA", productId: PRODUCT, items } }), "create");
  const body = { rowId: "R01", description: "스텐실 교체 주기를 2주로 단축", ownerId: "mfg.lead", dueDate: day(30) };
  await expect(409, create(draft.id, body), "draft pfmea");
  let r = ok(await call(E, "POST", `pfmeas/${draft.id}/submit`, { version: draft.version }), "submit");
  r = ok(await call("qms.reviewer", "POST", `pfmeas/${r.id}/review`, { version: r.version, body: { result: "APPROVED", comment: "검토" } }), "review");
  pfmea = ok(await call("qms.approver", "POST", `pfmeas/${r.id}/activate`, { version: r.version }), "activate");
  await expect(400, create(pfmea.id, { ...body, rowId: "X1" }), "bad rowId format");
  await expect(400, create(pfmea.id, { ...body, description: "" }), "empty description");
  await expect(400, create(pfmea.id, { ...body, ownerId: "" }), "empty owner");
  await expect(422, create(pfmea.id, { ...body, rowId: "R09" }), "row not in pfmea");
  await expect(422, create(pfmea.id, { ...body, dueDate: day(-1) }), "past due");
  await expect(422, create(pfmea.id, { ...body, dueDate: "2026-02-30" }), "invalid date");
  await expect(404, create(crypto.randomUUID(), body), "unknown pfmea");
  for (const user of ["qms.viewer", "qms.reviewer", "qms.approver"]) await expect(403, create(pfmea.id, body, user), `${user} cannot create`);
  act = ok(await create(pfmea.id, body), "create");
  assert.equal(act.status, "OPEN"); assert.equal(act.createdBy, "sub-qms.engineer");
  const list = ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/actions?status=OPEN&rowId=R01`), "list");
  assert.equal(list.length, 1);
  await expect(400, call("qms.viewer", "GET", `pfmeas/${pfmea.id}/actions?status=BOGUS`), "bad status filter");
});

await step("완료: 증빙·재평가 검증, 동시 완료 1건, 잔여 RPN·AP, 위험 조회 반영", async () => {
  const good = { evidenceUri: evidence, severity: 9, occurrence: 3, detection: 4, note: "교체 주기 단축 적용" };
  await expect(400, done(act, { ...good, evidenceUri: "not a url" }), "bad url");
  await expect(400, done(act, { ...good, occurrence: 0 }), "occurrence 0");
  await expect(400, done(act, { ...good, detection: 11 }), "detection 11");
  await expect(409, done(act, good, act.version + 5), "stale version");
  await expect(403, done(act, good, act.version, "qms.reviewer"), "reviewer cannot complete");
  const rs = await Promise.all([done(act, good), done(act, good), done(act, good)]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409, 409]);
  const a = rs.find((r) => r.status === 201).body;
  assert.equal(a.status, "DONE"); assert.equal(a.completedBy, "sub-qms.engineer");
  assert.equal(a.residualRpn, 108); assert.ok(["H", "M", "L"].includes(a.residualAp));
  await expect(409, done(a, good, a.version), "already done");
  await expect(409, call(E, "POST", `pfmea-actions/${a.id}/cancel`, { body: { reason: "x" }, version: a.version }), "cancel done");
  const risk = ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/risk`), "risk");
  const r1 = risk.rows.find((x) => x.rowId === "R01");
  assert.equal(r1.rpn, 504); assert.equal(r1.doneActions, 1); assert.equal(r1.openActions, 0); assert.equal(r1.residualRpn, 108);
  assert.equal(r1.residualActionRequired, true, "severity 9 stays action-required after re-evaluation");
  const r2 = risk.rows.find((x) => x.rowId === "R02");
  assert.equal(r2.doneActions, 0); assert.equal(r2.residualRpn, null);
  assert.equal(risk.summary.withoutAnyAction, 1, "R02 has no action; R01 has");
  act = a;
});

await step("재평가로 심각도를 낮추면 잔여 조치 불필요, 취소는 사유 필수·OPEN만", async () => {
  const second = ok(await create(pfmea.id, { rowId: "R02", description: "SPI 전수 검사 도입", ownerId: "qa.lead", dueDate: day(14) }), "create R02 action");
  const open = ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/risk`), "risk with open").rows.find((x) => x.rowId === "R02");
  assert.equal(open.openActions, 1); assert.equal(open.residualRpn, null);
  const finished = ok(await done(second, { evidenceUri: evidence, severity: 8, occurrence: 2, detection: 3 }), "complete R02");
  assert.equal(finished.residualRpn, 48);
  const after = ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/risk`), "risk after").rows.find((x) => x.rowId === "R02");
  assert.equal(after.residualActionRequired, false, "RPN 48 < 100 and severity 8 < 9");
  const third = ok(await create(pfmea.id, { rowId: "R03", description: "불필요 조치", ownerId: "qa.lead", dueDate: day(7) }), "create R03 action");
  await expect(400, call(E, "POST", `pfmea-actions/${third.id}/cancel`, { body: {}, version: third.version }), "reason required");
  await expect(403, call("qms.viewer", "POST", `pfmea-actions/${third.id}/cancel`, { body: { reason: "x" }, version: third.version }), "viewer cannot cancel");
  const cancelled = ok(await call(E, "POST", `pfmea-actions/${third.id}/cancel`, { body: { reason: "위험 낮음, 불필요" }, version: third.version }), "cancel");
  assert.equal(cancelled.status, "CANCELLED");
  await expect(409, done(cancelled, { evidenceUri: evidence, severity: 1, occurrence: 1, detection: 1 }, cancelled.version), "complete cancelled");
  await expect(404, call(E, "POST", `pfmea-actions/${crypto.randomUUID()}/cancel`, { body: { reason: "x" }, version: 1 }), "unknown action");
  const all = ok(await call("qms.viewer", "GET", `pfmeas/${pfmea.id}/actions`), "list all");
  assert.equal(all.length, 3);
});

console.log(`pfmea action e2e: ${passed}/3 passed`);
