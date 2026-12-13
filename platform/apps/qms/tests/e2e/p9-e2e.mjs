// P9 AI-assistant(mock 공급자)를 실 PostgreSQL·OIDC 모드 API로 검증한다(DEC-QMS-WEB-035). 실행 방법은 tests/e2e/README.md.
// 활성 API(ASSISTANT_PROVIDER=mock, 기본 4071)와 비활성 API(미설정, 기본 4070) 두 개가 필요하다.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const ON = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const OFF = process.env.QMS_API_OFF ?? "http://127.0.0.1:4070/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user, company = "1000") => (tokens[`${user}@${company}`] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=${company}`)).json()).access_token);
async function call(user, method, path, { body, version, company, api = ON } = {}) {
  const headers = { authorization: `Bearer ${await token(user, company)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${api}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text() };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36);
const KEY = `zq${run}`; // 이번 실행에서만 걸리는 고유 키워드
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const FAKE = "NCR:00000000-0000-0000-0000-000000000000";
let ncr, capa, complaint, audit, engineerAnswer;

await step("비활성 API: status enabled=false, 질의 503", async () => {
  const s = ok(await call("qms.engineer", "GET", "assistant/status", { api: OFF }), "off status");
  assert.equal(s.enabled, false);
  assert.match(s.notice, /외부 AI 공급자/);
  await expect(503, call("qms.engineer", "POST", "assistant/questions", { body: { question: "불량 현황" }, api: OFF }), "off ask");
});

await step("활성 API: status provider=mock, 입력 검증, 토큰 없음 401", async () => {
  const s = ok(await call("qms.inspector", "GET", "assistant/status"), "status");
  assert.equal(s.enabled, true);
  assert.equal(s.provider, "mock");
  await expect(400, call("qms.engineer", "POST", "assistant/questions", { body: { question: "a" } }), "1 char");
  await expect(400, call("qms.engineer", "POST", "assistant/questions", { body: { question: "가".repeat(1001) } }), "1001 chars");
  await expect(400, call("qms.engineer", "POST", "assistant/questions", { body: {} }), "missing");
  assert.equal((await fetch(`${ON}/assistant/status`)).status, 401);
});

await step("시드: NCR·CAPA·불만·감사·지적·조치(검사원·엔지니어 담당)", async () => {
  // 검사원이 사용자 디렉터리에 등록되도록 먼저 질의 1회(감사로그 기록 시 등록된다).
  assert.equal(ok(await call("qms.inspector", "POST", "assistant/questions", { body: { question: `${KEY} 시드 전` } }), "inspector seed ask").recordCount, 0);
  ncr = ok(await call("qms.engineer", "POST", "nonconformances", { body: { sourceType: "PROCESS", severity: "MAJOR", description: `${KEY} 납땜 불량 발생`, affectedReference: { sourceSystem: "MES", referenceType: "LOT", referenceId: `L-${run}` } } }), "ncr");
  capa = ok(await call("qms.engineer", "POST", "capas", { body: { title: `${KEY} 재발방지`, sourceReference: { sourceSystem: "QMS", referenceType: "NCR", referenceId: ncr.id }, dueDate: new Date(Date.now() + 30 * 86_400_000).toISOString() } }), "capa");
  complaint = ok(await call("qms.engineer", "POST", "complaints", { body: { complaintNo: `P9C-${run}`, customerCode: `CUST-${run}`, description: `${KEY} 고객 불만`, severity: "MINOR", receivedAt: new Date().toISOString() } }), "complaint");
  audit = ok(await call("qms.reviewer", "POST", "audits", { body: { auditNo: `P9A-${run}`, title: `${KEY} 공정 감사`, standard: "IATF16949", auditType: "PROCESS", area: "SMT", scope: "SMT 라인", plannedDate: day(7) } }), "audit");
  audit = ok(await call("qms.reviewer", "POST", `audits/${audit.id}/start`, { version: audit.version }), "start");
  ok(await call("qms.reviewer", "POST", `audits/${audit.id}/findings`, { version: audit.version, body: { clause: "8.5.1", grade: "MINOR", description: `${KEY} 지적 사항` } }), "finding");
  for (const [owner, title] of [["sub-qms.inspector", "검사원 조치"], ["sub-qms.engineer", "엔지니어 조치"]]) {
    ok(await call("qms.reviewer", "POST", "actions", { body: { sourceType: "COMPLAINT", sourceId: complaint.id, title: `${KEY} ${title}`, ownerId: owner, dueDate: day(3) } }), title);
  }
});

await step("엔지니어 질의: 7건 근거, 인용은 전달 기록만, 가짜 ref는 dropped", async () => {
  engineerAnswer = ok(await call("qms.engineer", "POST", "assistant/questions", { body: { question: `${KEY} 관련 현황 알려줘` } }), "ask");
  assert.equal(engineerAnswer.recordCount, 7); // NCR1 CAPA1 감사1 지적1 불만1 조치2
  assert.equal(engineerAnswer.provider, "mock");
  assert.deepEqual(engineerAnswer.citations.map((c) => c.ref), [`NCR:${ncr.id}`, `CAPA:${capa.id}`]);
  assert.deepEqual(engineerAnswer.citations.map((c) => c.type), ["NCR", "CAPA"]);
  assert.deepEqual(engineerAnswer.droppedCitations, [FAKE]);
  assert.ok(!engineerAnswer.answer.includes(FAKE));
  assert.ok(Number.isInteger(engineerAnswer.latencyMs));
});

await step("조회자도 열람 역할이라 7건(감사·지적·불만 포함)", async () => {
  assert.equal(ok(await call("qms.viewer", "POST", "assistant/questions", { body: { question: `${KEY} 현황` } }), "viewer ask").recordCount, 7);
});

await step("검사원: 감사·지적·불만·타인 조치 제외(NCR·CAPA·본인 조치 3건)", async () => {
  const r = ok(await call("qms.inspector", "POST", "assistant/questions", { body: { question: `${KEY} 현황` } }), "inspector ask");
  assert.equal(r.recordCount, 3);
  assert.ok(r.citations.every((c) => c.type === "NCR" || c.type === "CAPA"));
});

await step("대화 조회: 본인 목록·상세, 타인 404, 회사 격리", async () => {
  const list = ok(await call("qms.engineer", "GET", "assistant/conversations"), "list");
  assert.ok(list.some((c) => c.id === engineerAnswer.id));
  const one = ok(await call("qms.engineer", "GET", `assistant/conversations/${engineerAnswer.id}`), "get");
  assert.equal(one.answer, engineerAnswer.answer);
  assert.deepEqual(one.droppedCitations, [FAKE]);
  await expect(404, call("qms.reviewer", "GET", `assistant/conversations/${engineerAnswer.id}`), "other user");
  await expect(404, call("qms.engineer", "GET", `assistant/conversations/${engineerAnswer.id}`, { company: "2000" }), "other company same sub");
  await expect(400, call("qms.engineer", "GET", "assistant/conversations/not-a-uuid"), "bad uuid");
  const other = ok(await call("qms.engineer", "GET", "assistant/conversations", { company: "2000" }), "other company list");
  assert.ok(!other.some((c) => c.id === engineerAnswer.id));
});

await step("회사 격리·기록 없음: 타사 질의는 0건, 공급자 호출 없이 안내", async () => {
  const r = ok(await call("qms.engineer", "POST", "assistant/questions", { body: { question: `${KEY} 현황` }, company: "2000" }), "other company ask");
  assert.equal(r.recordCount, 0);
  assert.equal(r.latencyMs, 0);
  assert.deepEqual(r.citations, []);
  assert.match(r.answer, /찾지 못했습니다/);
});

console.log(`P9 E2E: ${passed} steps passed`);
