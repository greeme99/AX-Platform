// 내부감사 지적→CAPA(DEC-QMS-WEB-052-3): 전환 조건·등급 규칙·중복 방지·동시 전환·CAPA 내용을 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
// 전제: sub-qms.reviewer·approver가 이미 감사 기록을 남겨 사용자 디렉터리에 있어야 한다(p13과 같음).
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user) => (tokens[user] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=1000`)).json()).access_token);
async function call(user, method, path, { body, version } = {}) {
  const headers = { authorization: `Bearer ${await token(user)}` };
  if (body) headers["content-type"] = "application/json";
  if (version !== undefined) headers["if-match-version"] = String(version);
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, body: type.includes("json") ? await res.json() : null };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const [REVIEWER, APPROVER] = ["sub-qms.reviewer", "sub-qms.approver"];
const QA = [{ actorId: REVIEWER, department: "QA" }, { actorId: APPROVER, department: "품질보증" }];
const base = (no, extra = {}) => ({ auditNo: no, title: "내부감사 테스트", scope: "제조 공정 전반", auditeeDepartment: "MFG", plannedDate: day(30), leadAuditorId: REVIEWER, auditors: QA, ...extra });
const create = (body, user = "qms.engineer") => call(user, "POST", "audit-plans", { body });
const no = (tag) => `IA-${tag}-${run}`;

const mk = async (tag) => ok(await call("qms.engineer", "POST", "audit-plans", { body: base(`IA-${tag}-${run}`) }), `create ${tag}`);
const url = (a, p) => `audit-plans/${a.id}/${p}`;
const act = async (user, a, p, body, status = 201) => { const r = await call(user, "POST", url(a, p), { body, version: a.version }); assert.equal(r.status, status, `${p}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
// 호출 사용자(토큰)와 감사원 ID(sub)는 다르다: 토큰 qms.reviewer → actorId sub-qms.reviewer.
const [LEAD, SECOND, OUTSIDER] = ["qms.reviewer", "qms.approver", "qms.engineer"];

let a1; let capaId;
await step("준비: MAJOR·MINOR·관찰 지적이 있는 감사", async () => {
  a1 = await mk("E");
  a1 = await act(LEAD, a1, "start");
  a1 = await act(LEAD, a1, "checklist/Q01", { result: "NONCONFORM", note: "역할 미정의" });
  a1 = await act(LEAD, a1, "checklist/Q02", { result: "NONCONFORM", note: "기록 누락" });
  a1 = await act(LEAD, a1, "findings", { grade: "MAJOR", description: "역할 미정의", checklistCode: "Q01" });
  a1 = await act(LEAD, a1, "findings", { grade: "MINOR", description: "기록 누락", checklistCode: "Q02" });
  a1 = await act(LEAD, a1, "findings", { grade: "OBSERVATION", description: "개선 권고", clause: "9.1" });
  assert.deepEqual(a1.findings.map((f) => f.grade), ["MAJOR", "MINOR", "OBSERVATION"]);
});

const capaCall = (user, a, no, body, version = a.version) => call(user, "POST", url(a, `findings/${no}/capa`), { body, version });
await step("전환 검증: 기한·감사원·등급·없는 지적", async () => {
  const [f1, , f3] = a1.findings.map((f) => f.no);
  await expect(400, capaCall(LEAD, a1, f1, { dueDate: "not-a-date" }), "bad date");
  await expect(400, capaCall(LEAD, a1, f1, {}), "no date");
  await expect(422, capaCall(LEAD, a1, f1, { dueDate: day(-2) }), "past due");
  await expect(422, capaCall(LEAD, a1, f1, { dueDate: day(400) }), "too far");
  await expect(403, capaCall(OUTSIDER, a1, f1, { dueDate: day(30) }), "non-auditor");
  await expect(403, capaCall("qms.viewer", a1, f1, { dueDate: day(30) }), "viewer");
  await expect(404, capaCall(LEAD, a1, "NOPE-F99", { dueDate: day(30) }), "unknown finding");
  await expect(422, capaCall(LEAD, a1, f3, { dueDate: day(30) }), "observation cannot become CAPA");
  await expect(409, capaCall(LEAD, a1, f1, { dueDate: day(30) }, 99), "stale version");
  const planned = await mk("F");
  await expect(409, capaCall(LEAD, planned, `IA-F-${run}-F01`, { dueDate: day(30) }), "planned audit");
});

await step("전환: CAPA 생성·연결·중복 방지, 완료 뒤에도 가능", async () => {
  const [f1, f2] = a1.findings.map((f) => f.no);
  a1 = ok(await capaCall(SECOND, a1, f1, { dueDate: day(30) }), "convert F01");
  capaId = a1.findings[0].capaId;
  assert.ok(capaId); assert.equal(a1.findings[1].capaId, undefined);
  const capa = ok(await call("qms.engineer", "GET", `capas/${capaId}`), "get capa");
  assert.equal(capa.status, "DRAFT"); assert.equal(capa.createdBy, APPROVER);
  assert.deepEqual(capa.sourceReference, { sourceSystem: "QMS", referenceType: "INTERNAL_AUDIT_FINDING", referenceId: f1 });
  assert.match(capa.title, new RegExp(f1));
  await expect(409, capaCall(LEAD, a1, f1, { dueDate: day(30) }), "convert twice");
  for (const c of ["Q03", "Q04", "Q05", "Q06", "Q07", "Q08", "Q09", "Q10"]) a1 = await act(LEAD, a1, `checklist/${c}`, { result: "CONFORM" });
  a1 = await act(LEAD, a1, "complete");
  assert.equal(a1.status, "COMPLETED");
  a1 = ok(await capaCall(LEAD, a1, f2, { dueDate: day(60) }), "convert after complete");
  assert.ok(a1.findings[1].capaId && a1.findings[1].capaId !== capaId);
});

await step("동시 전환은 한 번만, 취소된 감사는 불가", async () => {
  let b = await mk("G");
  b = await act(LEAD, b, "start");
  b = await act(LEAD, b, "checklist/Q03", { result: "NONCONFORM", note: "x" });
  b = await act(LEAD, b, "findings", { grade: "MAJOR", description: "x", checklistCode: "Q03" });
  const no = b.findings[0].no;
  const results = await Promise.all([1, 2, 3].map(() => capaCall(LEAD, b, no, { dueDate: day(30) })));
  assert.equal(results.filter((r) => r.status === 201).length, 1, JSON.stringify(results.map((r) => r.status)));
  assert.equal(results.filter((r) => r.status === 409).length, 2);
  const h = await mk("H");
  const c = ok(await call("qms.engineer", "POST", url(h, "cancel"), { version: h.version }), "cancel");
  assert.equal(c.status, "CANCELLED");
  await expect(409, capaCall(LEAD, c, `IA-H-${run}-F01`, { dueDate: day(30) }), "cancelled audit");
});

console.log(`internal-audit-capa-e2e: ${passed}/4 passed`);
