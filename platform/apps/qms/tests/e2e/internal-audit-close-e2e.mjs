// 내부감사 보고서·검토 종결(DEC-QMS-WEB-052-4): 보고서 작성 권한·종결 조건(보고서·CAPA 종결)·참여자 종결 금지·동시 종결을 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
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

const [LEAD, ENG, APPR, EFF] = ["qms.reviewer", "qms.engineer", "qms.approver", "qms.effectiveness-reviewer"];
const ENG_ID = "sub-qms.engineer";
// 팀장 reviewer + 감사원 engineer(approver는 참여하지 않는다).
const TEAM = [{ actorId: REVIEWER, department: "QA" }, { actorId: ENG_ID, department: "QA" }];
const mk = async (tag, extra = {}) => ok(await call(ENG, "POST", "audit-plans", { body: base(`IA-${tag}-${run}`, { auditors: TEAM, ...extra }) }), `create ${tag}`);
const url = (a, p) => `audit-plans/${a.id}/${p}`;
const act = async (user, a, p, body, status = 201) => { const r = await call(user, "POST", url(a, p), { body, version: a.version }); assert.equal(r.status, status, `${p}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
const put = (user, a, body, version = a.version) => call(user, "PUT", url(a, "report"), { body, version });
const REPORT = { summary: "감사 결과 요약", conclusion: "NEEDS_IMPROVEMENT" };
// 문항을 모두 판정하고 완료까지: nc 문항 코드를 주면 그 문항은 부적합 + MAJOR 지적.
async function completed(tag, nc) {
  let a = await mk(tag);
  a = await act(LEAD, a, "start");
  for (const i of a.checklist) {
    if (i.code === nc) { a = await act(LEAD, a, `checklist/${i.code}`, { result: "NONCONFORM", note: "부적합" }); a = await act(LEAD, a, "findings", { grade: "MAJOR", description: "부적합", checklistCode: nc }); }
    else a = await act(LEAD, a, `checklist/${i.code}`, { result: "CONFORM" });
  }
  return act(LEAD, a, "complete");
}
// CAPA를 DRAFT에서 종결까지 진행한다(조치 담당 engineer, 승인 approver, 유효성 검토·종결 effectiveness-reviewer).
async function closeCapa(capaId) {
  let c = ok(await call(ENG, "GET", `capas/${capaId}`), "get capa");
  c = ok(await call(ENG, "PATCH", `capas/${c.id}`, { body: { rootCause: "원인", effectivenessCriteria: "재발 0건", observationDays: 30 }, version: c.version }), "patch");
  ok(await call(ENG, "POST", `capas/${c.id}/actions`, { body: { actionType: "CORRECTIVE", description: "조치", ownerId: ENG_ID, dueDate: day(30) }, version: c.version }), "action");
  c = ok(await call(ENG, "GET", `capas/${c.id}`), "get");
  c = ok(await call(ENG, "POST", `capas/${c.id}/submit`, { body: { comment: "제출" }, version: c.version }), "submit");
  c = ok(await call(APPR, "POST", `capas/${c.id}/approve`, { body: { comment: "승인" }, version: c.version }), "approve");
  c = ok(await call(ENG, "POST", `capas/${c.id}/start`, { body: { comment: "착수" }, version: c.version }), "start");
  ok(await call(ENG, "POST", `capas/${c.id}/actions/${c.actions[0].id}/complete`, { body: { evidenceUri: "https://files.example.com/capa.pdf", completedAt: new Date().toISOString() } }), "complete action");
  c = ok(await call(ENG, "GET", `capas/${c.id}`), "get");
  c = ok(await call(EFF, "POST", `capas/${c.id}/effectiveness-review`, { body: { result: "EFFECTIVE", evidence: "재발 없음", observedFrom: day(-30), observedTo: day(0) }, version: c.version }), "effectiveness");
  c = ok(await call(EFF, "POST", `capas/${c.id}/close`, { body: { closureReason: "유효성 확인" }, version: c.version }), "close capa");
  assert.equal(c.status, "CLOSED");
}

let a1;
await step("보고서: 팀장만, COMPLETED만, 입력 검증, 종결 전 덮어쓰기", async () => {
  a1 = await completed("I", "Q01");
  const early = await mk("J");
  await expect(409, put(LEAD, early, REPORT), "report before completion");
  await expect(403, put(ENG, a1, REPORT), "non-lead auditor cannot write");
  await expect(403, put(APPR, a1, REPORT), "non-auditor cannot write");
  await expect(403, put("qms.viewer", a1, REPORT), "viewer cannot write");
  await expect(400, put(LEAD, a1, { ...REPORT, conclusion: "GOOD" }), "bad conclusion");
  await expect(400, put(LEAD, a1, { ...REPORT, summary: "" }), "empty summary");
  await expect(409, put(LEAD, a1, REPORT, 99), "stale version");
  a1 = ok(await put(LEAD, a1, REPORT), "write");
  assert.equal(a1.report.conclusion, "NEEDS_IMPROVEMENT"); assert.equal(a1.report.writtenBy, REVIEWER);
  a1 = ok(await put(LEAD, a1, { summary: "수정본", conclusion: "INEFFECTIVE" }), "overwrite");
  assert.equal(a1.report.summary, "수정본"); assert.equal(a1.version >= 2, true);
});

await step("종결 조건: 보고서·CAPA 종결·참여자·역할", async () => {
  const noReport = await completed("K");
  await expect(422, call(APPR, "POST", url(noReport, "close"), { version: noReport.version }), "no report");
  for (const user of [LEAD, ENG, "qms.viewer"]) await expect(403, call(user, "POST", url(a1, "close"), { version: a1.version }), `${user} cannot close`);
  await expect(422, call(APPR, "POST", url(a1, "close"), { version: a1.version }), "finding without CAPA");
  // 승인자가 감사원인 감사는 그 승인자가 종결할 수 없다.
  const mine = ok(await call(ENG, "POST", "audit-plans", { body: base(`IA-L-${run}`, { leadAuditorId: APPROVER, auditors: [{ actorId: APPROVER, department: "QA" }, { actorId: ENG_ID, department: "QA" }] }) }), "approver-led audit");
  let m = await act(APPR, mine, "start");
  for (const i of m.checklist) m = await act(APPR, m, `checklist/${i.code}`, { result: "CONFORM" });
  m = await act(APPR, m, "complete");
  m = ok(await call(APPR, "PUT", url(m, "report"), { body: REPORT, version: m.version }), "report");
  await expect(403, call(APPR, "POST", url(m, "close"), { version: m.version }), "participant cannot close");
  // CAPA 전환 뒤 CAPA가 종결되기 전에는 종결 불가.
  a1 = ok(await call(LEAD, "POST", url(a1, `findings/${a1.findings[0].no}/capa`), { body: { dueDate: day(60) }, version: a1.version }), "convert");
  await expect(422, call(APPR, "POST", url(a1, "close"), { version: a1.version }), "CAPA still open");
});

await step("종결: CAPA 종결 뒤 승인자가 종결, 종결 뒤 변경 불가", async () => {
  await closeCapa(a1.findings[0].capaId);
  const closed = ok(await call(APPR, "POST", url(a1, "close"), { version: a1.version }), "close");
  assert.equal(closed.status, "CLOSED"); assert.equal(closed.closedBy, "sub-qms.approver");
  await expect(409, call(APPR, "POST", url(closed, "close"), { version: closed.version }), "close twice");
  await expect(409, put(LEAD, closed, REPORT, closed.version), "report after close");
  await expect(409, call(LEAD, "POST", url(closed, `findings/${closed.findings[0].no}/capa`), { body: { dueDate: day(30) }, version: closed.version }), "convert after close");
});

await step("동시 종결은 한 번만, 지적 없는 감사는 보고서만으로 종결", async () => {
  let b = await completed("M");
  b = ok(await put(LEAD, b, REPORT), "report");
  await expect(409, call(APPR, "POST", url(b, "close"), { version: 99 }), "stale version");
  const results = await Promise.all([1, 2, 3].map(() => call(APPR, "POST", url(b, "close"), { version: b.version })));
  assert.equal(results.filter((r) => r.status === 201).length, 1, JSON.stringify(results.map((r) => r.status)));
  assert.equal(results.filter((r) => r.status === 409).length, 2);
});

console.log(`internal-audit-close-e2e: ${passed}/4 passed`);
