// 내부감사 점검표·수행(DEC-QMS-WEB-052-2): 시작·판정·지적·완료 규칙과 감사원 권한·동시 완료를 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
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
// 판정·지적처럼 version을 올리는 호출을 이어서 한다.
const act = async (user, a, p, body, status = 201) => { const r = await call(user, "POST", url(a, p), { body, version: a.version }); assert.equal(r.status, status, `${p}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
// 호출 사용자(토큰)와 감사원 ID(sub)는 다르다: 토큰 qms.reviewer → actorId sub-qms.reviewer.
const [LEAD, SECOND, OUTSIDER] = ["qms.reviewer", "qms.approver", "qms.engineer"];

let a1;
await step("시작: 팀장만, PLANNED만, 점검표 10문항 생성", async () => {
  a1 = await mk("C");
  await expect(409, call(LEAD, "POST", url(a1, "checklist/Q01"), { body: { result: "CONFORM" }, version: a1.version }), "answer before start");
  await expect(403, call(OUTSIDER, "POST", url(a1, "start"), { version: a1.version }), "non-auditor cannot start");
  await expect(403, call(SECOND, "POST", url(a1, "start"), { version: a1.version }), "non-lead auditor cannot start");
  await expect(403, call("qms.viewer", "POST", url(a1, "start"), { version: a1.version }), "viewer cannot start");
  await expect(409, call(LEAD, "POST", url(a1, "start"), { version: 99 }), "stale version");
  a1 = await act(LEAD, a1, "start");
  assert.equal(a1.status, "IN_PROGRESS"); assert.equal(a1.checklist.length, 10); assert.equal(a1.startedBy, REVIEWER);
  assert.ok(a1.checklist.every((i) => i.code && i.clause && i.question && !i.result));
  await expect(409, call(LEAD, "POST", url(a1, "start"), { version: a1.version }), "start twice");
});

await step("판정: 입력 검증·감사원만·재판정 이력", async () => {
  await expect(400, call(LEAD, "POST", url(a1, "checklist/Q01"), { body: { result: "MAYBE" }, version: a1.version }), "bad result");
  await expect(422, call(LEAD, "POST", url(a1, "checklist/Q01"), { body: { result: "NONCONFORM" }, version: a1.version }), "NONCONFORM needs note");
  await expect(404, call(LEAD, "POST", url(a1, "checklist/Q99"), { body: { result: "CONFORM" }, version: a1.version }), "unknown code");
  await expect(403, call(OUTSIDER, "POST", url(a1, "checklist/Q01"), { body: { result: "CONFORM" }, version: a1.version }), "non-auditor cannot answer");
  await expect(409, call(LEAD, "POST", url(a1, "checklist/Q01"), { body: { result: "CONFORM" }, version: 99 }), "stale version");
  a1 = await act(LEAD, a1, "checklist/Q01", { result: "CONFORM" });
  a1 = await act(SECOND, a1, "checklist/Q01", { result: "NA", note: "해당 없음" });
  const q1 = a1.checklist.find((i) => i.code === "Q01");
  assert.equal(q1.result, "NA"); assert.equal(q1.answeredBy, APPROVER); assert.deepEqual([...q1.answerers].sort(), [REVIEWER, APPROVER].sort());
});

await step("지적: 판정 선행·등급 규칙·부적합 판정 유지, 완료 조건", async () => {
  const f = (body) => call(LEAD, "POST", url(a1, "findings"), { body, version: a1.version });
  await expect(400, f({ grade: "BAD", description: "x", clause: "7.2" }), "bad grade");
  await expect(422, f({ grade: "MAJOR", description: "x" }), "no clause, no code");
  await expect(422, f({ grade: "OBSERVATION", description: "x", checklistCode: "Q99" }), "unknown item");
  await expect(422, f({ grade: "OBSERVATION", description: "x", checklistCode: "Q02" }), "item not answered yet");
  await expect(403, call(OUTSIDER, "POST", url(a1, "findings"), { body: { grade: "OBSERVATION", description: "x", clause: "7.2" }, version: a1.version }), "non-auditor cannot raise");
  for (const c of ["Q03", "Q04", "Q05", "Q06", "Q07", "Q08", "Q09", "Q10"]) a1 = await act(LEAD, a1, `checklist/${c}`, { result: "CONFORM" });
  await expect(422, call(LEAD, "POST", url(a1, "complete"), { version: a1.version }), "Q02 unanswered");
  a1 = await act(SECOND, a1, "checklist/Q02", { result: "NONCONFORM", note: "교정 기록 누락" });
  await expect(422, call(LEAD, "POST", url(a1, "complete"), { version: a1.version }), "nonconform without finding");
  await expect(422, f({ grade: "MAJOR", description: "x", checklistCode: "Q01" }), "MAJOR on non-NONCONFORM item");
  a1 = await act(SECOND, a1, "findings", { grade: "MAJOR", description: "교정 기록 누락", checklistCode: "Q02" });
  assert.equal(a1.findings[0].no, `IA-C-${run}-F01`); assert.equal(a1.findings[0].clause, "5.3"); assert.equal(a1.findings[0].raisedBy, APPROVER);
  await expect(422, call(LEAD, "POST", url(a1, "checklist/Q02"), { body: { result: "CONFORM" }, version: a1.version }), "item with MAJOR must stay NONCONFORM");
  a1 = await act(LEAD, a1, "findings", { grade: "OBSERVATION", description: "개선 권고", clause: "9.1" });
  assert.equal(a1.findings[1].no, `IA-C-${run}-F02`); assert.equal(a1.findings[1].checklistCode, undefined);
});

await step("완료: 팀장만, 완료 뒤 수행 불가, 동시 완료는 한 번만", async () => {
  await expect(403, call(SECOND, "POST", url(a1, "complete"), { version: a1.version }), "non-lead cannot complete");
  await expect(409, call(LEAD, "POST", url(a1, "complete"), { version: 99 }), "stale version");
  a1 = await act(LEAD, a1, "complete");
  assert.equal(a1.status, "COMPLETED"); assert.equal(a1.completedBy, REVIEWER);
  await expect(409, call(LEAD, "POST", url(a1, "checklist/Q01"), { body: { result: "CONFORM" }, version: a1.version }), "answer after complete");
  await expect(409, call(LEAD, "POST", url(a1, "findings"), { body: { grade: "OBSERVATION", description: "x", clause: "7.2" }, version: a1.version }), "finding after complete");
  await expect(409, call(LEAD, "POST", url(a1, "complete"), { version: a1.version }), "complete twice");
  let b = await mk("D");
  b = await act(LEAD, b, "start");
  for (const i of b.checklist) b = await act(LEAD, b, `checklist/${i.code}`, { result: "CONFORM" });
  const results = await Promise.all([1, 2, 3].map(() => call(LEAD, "POST", url(b, "complete"), { version: b.version })));
  assert.equal(results.filter((r) => r.status === 201).length, 1, JSON.stringify(results.map((r) => r.status)));
  assert.equal(results.filter((r) => r.status === 409).length, 2);
});

console.log(`internal-audit-conduct-e2e: ${passed}/4 passed`);
