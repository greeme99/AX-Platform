// P7 내부감사(계획→실시→지적→완료→종결)와 통합 조치(담당자 완료→별도 검증)를 실 PostgreSQL·OIDC 모드 API로 검증한다(DEC-QMS-WEB-033). 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4070/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user) => (tokens[user] ??= (await (await fetch(`${IDP}/__token?user=${user}`)).json()).access_token);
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
const detail = (b) => b.detail ?? JSON.stringify(b);
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const ENGINEER = "sub-qms.engineer";
let audit, findingMajor, findingObs, action;

// 담당자 디렉터리 등록을 위해 엔지니어가 한 번 쓰기를 한다.
const complaint = ok(await call("qms.engineer", "POST", "complaints", { body: { complaintNo: `P7C-${run}`, customerCode: `CUST-${run}`, description: "감사 조치 출처", severity: "MINOR", receivedAt: new Date().toISOString() } }), "seed complaint");

await step("감사 계획: 템플릿 점검표 복사, 권한·중복·입력 검증", async () => {
  const body = { auditNo: `IA-${run}`, title: "2026 하반기 IATF 공정 감사", standard: "IATF16949", auditType: "PROCESS", area: "SMT 라인", scope: "SMT 1~3라인 공정", plannedDate: day(7) };
  await expect(403, call("qms.engineer", "POST", "audits", { body }), "engineer cannot plan");
  audit = ok(await call("qms.reviewer", "POST", "audits", { body }), "create");
  assert.equal(audit.status, "PLANNED");
  assert.equal(audit.checklist.length, 12);
  assert.deepEqual([audit.checklist[0].code, audit.checklist[0].clause], ["Q01", "7.1.5.1.1"]);
  await expect(409, call("qms.reviewer", "POST", "audits", { body }), "duplicate auditNo");
  await expect(400, call("qms.reviewer", "POST", "audits", { body: { ...body, auditNo: `IA2-${run}`, standard: "ISO14001" } }), "unknown standard");
  await expect(403, call("qms.inspector", "GET", "audits"), "inspector cannot read audits");
});

await step("감사 실시: 시작 전 판정 409, 부적합 메모 필수, 지적 번호 부여", async () => {
  await expect(409, call("qms.reviewer", "POST", `audits/${audit.id}/checklist/Q01`, { version: audit.version, body: { result: "CONFORM" } }), "answer before start");
  audit = ok(await call("qms.reviewer", "POST", `audits/${audit.id}/start`, { version: audit.version }), "start");
  assert.equal(audit.status, "IN_PROGRESS");
  assert.match(detail(await expect(422, call("qms.reviewer", "POST", `audits/${audit.id}/checklist/Q03`, { version: audit.version, body: { result: "NONCONFORM" } }), "nonconform without note")), /needs a note/);
  await expect(404, call("qms.reviewer", "POST", `audits/${audit.id}/checklist/Q99`, { version: audit.version, body: { result: "CONFORM" } }), "unknown item");
  const lastCode = audit.checklist.at(-1).code;
  for (const item of audit.checklist) {
    const body = item.code === "Q03" ? { result: "NONCONFORM", note: "특별특성 표시 누락(관리계획 Rev.C)" } : item.code === "Q12" ? { result: "OBSERVATION", note: "실수방지 점검 주기 불명확" } : { result: "CONFORM" };
    // 마지막 문항은 승인 역할도 가진 공동 감사원이 판정한다(감사 종결 직무분리 확인용).
    audit = ok(await call(item.code === lastCode ? "qms.allrounder" : "qms.reviewer", "POST", `audits/${audit.id}/checklist/${item.code}`, { version: audit.version, body }), `answer ${item.code}`);
  }
  await expect(409, call("qms.reviewer", "POST", `audits/${audit.id}/checklist/Q01`, { version: audit.version - 1, body: { result: "CONFORM" } }), "stale version");
});

await step("감사 완료: 부적합 문항에 MAJOR·MINOR 지적이 있어야 함", async () => {
  audit = ok(await call("qms.reviewer", "POST", `audits/${audit.id}/findings`, { version: audit.version, body: { checklistCode: "Q12", grade: "OBSERVATION", description: "점검 주기 문서화 권고" } }), "observation");
  assert.match(detail(await expect(422, call("qms.reviewer", "POST", `audits/${audit.id}/complete`, { version: audit.version }), "Q03 not covered")), /Q03/);
  await expect(422, call("qms.reviewer", "POST", `audits/${audit.id}/findings`, { version: audit.version, body: { grade: "MINOR", description: "조항 없음" } }), "no clause");
  audit = ok(await call("qms.reviewer", "POST", `audits/${audit.id}/findings`, { version: audit.version, body: { checklistCode: "Q03", grade: "MAJOR", description: "관리계획에 특별특성 기호 미표시" } }), "major");
  assert.deepEqual(audit.findings.map((f) => [f.findingNo, f.clause]), [[`IA-${run}-F01`, "10.2.4"], [`IA-${run}-F02`, "8.3.3.3"]]);
  [findingObs, findingMajor] = audit.findings;
  assert.match(detail(await expect(422, call("qms.reviewer", "POST", `audits/${audit.id}/checklist/Q03`, { version: audit.version, body: { result: "CONFORM" } }), "rejudge item with major")), /must stay NONCONFORM/);
  assert.match(detail(await expect(422, call("qms.reviewer", "POST", `audits/${audit.id}/findings`, { version: audit.version, body: { checklistCode: "Q01", grade: "MINOR", description: "적합 문항 지적" } }), "minor on conform item")), /judged NONCONFORM/);
  audit = ok(await call("qms.reviewer", "POST", `audits/${audit.id}/complete`, { version: audit.version }), "complete");
  assert.equal(audit.status, "COMPLETED");
  await expect(409, call("qms.reviewer", "POST", `audits/${audit.id}/findings`, { version: audit.version, body: { clause: "8.5.1", grade: "MINOR", description: "늦은 지적" } }), "finding after completion");
});

await step("통합 조치: 출처·담당자 검증, 담당자만 완료, 완료자 아닌 검토자 검증·반려", async () => {
  const base = { sourceType: "AUDIT_FINDING", sourceId: findingMajor.id, title: "관리계획 특별특성 기호 보완", ownerId: ENGINEER, dueDate: day(14) };
  await expect(422, call("qms.reviewer", "POST", "actions", { body: { ...base, sourceId: crypto.randomUUID() } }), "missing source");
  assert.match(detail(await expect(422, call("qms.reviewer", "POST", "actions", { body: { ...base, ownerId: "sub-nobody" } }), "unknown owner")), /not a known QMS user/);
  await expect(403, call("qms.inspector", "POST", "actions", { body: base }), "inspector cannot create");
  action = ok(await call("qms.reviewer", "POST", "actions", { body: base }), "create action");
  assert.equal(action.status, "OPEN");
  await expect(403, call("qms.reviewer", "POST", `actions/${action.id}/complete`, { version: action.version, body: { note: "대리 완료" } }), "non-owner complete");
  await expect(400, call("qms.engineer", "POST", `actions/${action.id}/complete`, { version: action.version, body: { note: "증빙", evidenceUri: "ftp://files.example/cp" } }), "non-http evidence");
  await expect(404, call("qms.inspector", "GET", `actions/${action.id}`), "inspector cannot read others' action");
  action = ok(await call("qms.engineer", "POST", `actions/${action.id}/complete`, { version: action.version, body: { note: "관리계획 Rev.D 반영", evidenceUri: "https://dms.example/cp/rev-d" } }), "owner complete");
  assert.equal(action.status, "COMPLETED");
  await expect(403, call("qms.engineer", "POST", `actions/${action.id}/verify`, { version: action.version, body: { result: "VERIFIED" } }), "engineer lacks reviewer role");
  await expect(422, call("qms.reviewer", "POST", `actions/${action.id}/verify`, { version: action.version, body: { result: "REJECTED" } }), "reject without comment");
  action = ok(await call("qms.reviewer", "POST", `actions/${action.id}/verify`, { version: action.version, body: { result: "REJECTED", comment: "작업표준에도 반영 필요" } }), "reject");
  assert.equal(action.status, "OPEN");
  action = ok(await call("qms.engineer", "POST", `actions/${action.id}/complete`, { version: action.version, body: { note: "작업표준 WI-SMT-03 개정 포함" } }), "re-complete");
  action = ok(await call("qms.reviewer", "POST", `actions/${action.id}/verify`, { version: action.version, body: { result: "VERIFIED", comment: "현장 확인" } }), "verify");
  assert.equal(action.status, "VERIFIED");
  assert.deepEqual(action.history.map((h) => h.kind), ["COMPLETED", "REJECTED", "COMPLETED", "VERIFIED"]);
});

await step("지적 종결: 미결 조치 422, 취소는 승인자, 검증 후 종결, 종결 지적엔 조치 불가", async () => {
  const extra = ok(await call("qms.reviewer", "POST", "actions", { body: { sourceType: "AUDIT_FINDING", sourceId: findingMajor.id, title: "수평 전개", ownerId: ENGINEER, dueDate: day(-1) } }), "open extra");
  const listed = ok(await call("qms.engineer", "GET", `actions?ownerId=${ENGINEER}&status=OPEN`), "my open actions");
  assert.ok(listed.find((a) => a.id === extra.id)?.overdue, "past due action is overdue");
  assert.match(detail(await expect(422, call("qms.approver", "POST", `audit-findings/${findingMajor.id}/close`, { version: findingMajor.version }), "open action")), /verified or cancelled/);
  await expect(403, call("qms.reviewer", "POST", `actions/${extra.id}/cancel`, { version: extra.version, body: { reason: "x" } }), "reviewer cannot cancel");
  ok(await call("qms.approver", "POST", `actions/${extra.id}/cancel`, { version: extra.version, body: { reason: "본 조치에 포함" } }), "cancel extra");
  const mine = ok(await call("qms.reviewer", "POST", "actions", { body: { sourceType: "AUDIT_FINDING", sourceId: findingMajor.id, title: "승인자 담당 조치", ownerId: "sub-qms.allrounder", dueDate: day(3) } }), "approver-owned action");
  assert.match(detail(await expect(403, call("qms.allrounder", "POST", `actions/${mine.id}/cancel`, { version: mine.version, body: { reason: "본인 취소" } }), "owner cancels own")), /owner or completer/);
  ok(await call("qms.approver", "POST", `actions/${mine.id}/cancel`, { version: mine.version, body: { reason: "중복" } }), "other approver cancels");
  const closed = ok(await call("qms.approver", "POST", `audit-findings/${findingMajor.id}/close`, { version: findingMajor.version }), "close major");
  assert.equal(closed.status, "CLOSED");
  await expect(422, call("qms.reviewer", "POST", "actions", { body: { sourceType: "AUDIT_FINDING", sourceId: findingMajor.id, title: "늦은 조치", ownerId: ENGINEER, dueDate: day(3) } }), "closed finding");
  ok(await call("qms.approver", "POST", `audit-findings/${findingObs.id}/close`, { version: findingObs.version }), "observation closes without action");
});

await step("감사 종결: 지적자·감사 책임자 본인 403, 다른 승인자 종결", async () => {
  const self = ok(await call("qms.allrounder", "POST", "audits", { body: { auditNo: `IA-SELF-${run}`, title: "자체 감사", standard: "ISO9001", auditType: "SYSTEM", area: "품질팀", scope: "문서관리", plannedDate: day(1) } }), "allrounder plans");
  assert.equal(self.checklist.length, 15);
  let a = ok(await call("qms.allrounder", "POST", `audits/${self.id}/start`, { version: self.version }), "start");
  for (const item of a.checklist) a = ok(await call("qms.allrounder", "POST", `audits/${a.id}/checklist/${item.code}`, { version: a.version, body: item.code === "Q01" ? { result: "NA" } : item.code === "Q02" ? { result: "OBSERVATION", note: "요구사항 목록 갱신일 없음" } : { result: "CONFORM" } }), item.code);
  a = ok(await call("qms.allrounder", "POST", `audits/${a.id}/findings`, { version: a.version, body: { checklistCode: "Q02", grade: "OBSERVATION", description: "갱신일 기록 권고" } }), "observation");
  a = ok(await call("qms.allrounder", "POST", `audits/${a.id}/complete`, { version: a.version }), "complete");
  const [obs] = a.findings;
  await expect(403, call("qms.allrounder", "POST", `audit-findings/${obs.id}/close`, { version: obs.version }), "finding author closes own");
  ok(await call("qms.approver", "POST", `audit-findings/${obs.id}/close`, { version: obs.version }), "other approver closes finding");
  a = ok(await call("qms.viewer", "GET", `audits/${a.id}`), "reload");
  await expect(403, call("qms.allrounder", "POST", `audits/${a.id}/close`, { version: a.version }), "lead auditor closes own");
  ok(await call("qms.approver", "POST", `audits/${a.id}/close`, { version: a.version }), "other approver closes");
  assert.match(detail(await expect(403, call("qms.allrounder", "POST", `audits/${audit.id}/close`, { version: audit.version }), "co-auditor closes")), /answered items or raised findings/);
  audit = ok(await call("qms.approver", "POST", `audits/${audit.id}/close`, { version: audit.version }), "close main audit");
  assert.equal(audit.status, "CLOSED");
});

await step("출처 공통 조치·Queue 조회: 불만·SCAR 출처, CAPA 조치 읽기 전용 합산, 검사원 담당 조회", async () => {
  const scar = ok(await call("qms.engineer", "POST", "scars", { body: { scarNo: `P7S-${run}`, supplierCode: `SUP-${run}`, title: "포장 불량", description: "외관 손상", dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString() } }), "scar");
  ok(await call("qms.engineer", "POST", "actions", { body: { sourceType: "COMPLAINT", sourceId: complaint.id, title: "고객 회신", ownerId: ENGINEER, dueDate: day(2) } }), "complaint action");
  ok(await call("qms.engineer", "POST", "actions", { body: { sourceType: "SCAR", sourceId: scar.id, title: "협력사 방문 점검", ownerId: ENGINEER, dueDate: day(5) } }), "scar action");
  const byComplaint = ok(await call("qms.viewer", "GET", `actions?sourceType=COMPLAINT&sourceId=${complaint.id}`), "by source");
  assert.equal(byComplaint.length, 1);
  const capa = ok(await call("qms.viewer", "GET", "actions?sourceType=CAPA"), "capa merged");
  assert.ok(capa.every((a) => a.readOnly && a.sourceType === "CAPA"));
  ok(await call("qms.inspector", "GET", "actions?ownerId=sub-qms.inspector"), "inspector reads own actions");
  const forced = ok(await call("qms.inspector", "GET", `actions?ownerId=${ENGINEER}`), "inspector asks for others");
  assert.ok(forced.every((a) => a.ownerId === "sub-qms.inspector"), "inspector only sees own actions");
  assert.ok((await call("qms.viewer", "GET", "actors?q=a&q=b")).status < 500, "repeated q must not 500");
  await expect(400, call("qms.viewer", "GET", "actors?q=a"), "one-char owner search");
  const findings = ok(await call("qms.viewer", "GET", "audit-findings?status=CLOSED"), "findings");
  const major = findings.find((f) => f.id === findingMajor.id);
  assert.deepEqual(major.actionCounts, { VERIFIED: 1, CANCELLED: 2 });
  const users = ok(await call("qms.viewer", "GET", "actors?q=engineer"), "owner search");
  assert.ok(users.some((u) => u.actorId === ENGINEER));
});

console.log(`\nP7 E2E PASS ${passed}`);
