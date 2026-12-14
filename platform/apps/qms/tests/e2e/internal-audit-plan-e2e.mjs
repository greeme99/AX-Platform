// 내부감사 계획·일정(DEC-QMS-WEB-052-1): 입력 검증·자기 부서 감사 금지·감사원 교체·취소·동시 취소를 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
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

let audit;
await step("계획 등록: 입력 검증·독립성·권한·중복", async () => {
  await expect(400, create(base("bad no!")), "bad auditNo");
  await expect(400, create(base(no("A"), { auditors: [] })), "no auditors");
  await expect(400, create(base(no("A"), { title: "" })), "empty title");
  await expect(422, create(base(no("A"), { plannedDate: "2026-02-30" })), "invalid date");
  await expect(422, create(base(no("A"), { plannedDate: day(-400) })), "too far past");
  await expect(422, create(base(no("A"), { plannedDate: day(1200) })), "too far future");
  await expect(422, create(base(no("A"), { leadAuditorId: "sub-qms.engineer" })), "lead not an auditor");
  await expect(422, create(base(no("A"), { auditors: [QA[0], QA[0]] })), "duplicate auditor");
  await expect(422, create(base(no("A"), { auditors: [{ actorId: REVIEWER, department: " mfg " }, QA[1]] })), "own department (case/space-insensitive)");
  await expect(422, create(base(no("A"), { auditors: [...QA, { actorId: `nobody-${run}`, department: "QA" }] })), "unknown user");
  for (const user of ["qms.viewer", "qms.reviewer", "qms.approver"]) await expect(403, create(base(no("A")), user), `${user} cannot create`);
  audit = ok(await create(base(no("A"))), "create");
  assert.equal(audit.status, "PLANNED"); assert.equal(audit.version, 1); assert.equal(audit.year, Number(day(30).slice(0, 4)));
  assert.equal(audit.leadAuditorId, REVIEWER); assert.deepEqual(audit.checklist, []); assert.deepEqual(audit.findings, []);
  await expect(409, create(base(no("A"))), "duplicate auditNo");
});

await step("연도·상태 목록, 열람 권한", async () => {
  const year = Number(day(30).slice(0, 4));
  const list = ok(await call("qms.viewer", "GET", `audit-plans?year=${year}&status=PLANNED`), "list");
  assert.ok(list.some((a) => a.id === audit.id));
  assert.ok(list.every((a) => a.year === year && a.status === "PLANNED"));
  assert.equal(ok(await call("qms.viewer", "GET", `audit-plans?year=${year + 50}`), "other year").length, 0);
  await expect(400, call("qms.viewer", "GET", "audit-plans?year=1999"), "bad year");
  await expect(400, call("qms.viewer", "GET", "audit-plans?status=NOPE"), "bad status");
  await expect(403, call("qms.inspector", "GET", "audit-plans"), "inspector cannot list");
  assert.equal(ok(await call("qms.reviewer", "GET", `audit-plans/${audit.id}`), "get").auditNo, no("A"));
  await expect(404, call("qms.viewer", "GET", `audit-plans/${crypto.randomUUID()}`), "unknown");
});

await step("감사원 교체: 버전 확인·독립성 재검사·권한", async () => {
  const next = { leadAuditorId: APPROVER, auditors: [{ actorId: APPROVER, department: "QA" }] };
  await expect(409, call("qms.engineer", "PUT", `audit-plans/${audit.id}/auditors`, { body: next, version: 99 }), "stale version");
  await expect(422, call("qms.engineer", "PUT", `audit-plans/${audit.id}/auditors`, { body: { leadAuditorId: APPROVER, auditors: [{ actorId: APPROVER, department: "mfg" }] }, version: audit.version }), "own department on replace");
  await expect(403, call("qms.viewer", "PUT", `audit-plans/${audit.id}/auditors`, { body: next, version: audit.version }), "viewer cannot");
  const updated = ok(await call("qms.engineer", "PUT", `audit-plans/${audit.id}/auditors`, { body: next, version: audit.version }), "replace");
  assert.equal(updated.version, 2); assert.equal(updated.leadAuditorId, APPROVER); assert.equal(updated.auditors.length, 1);
  audit = updated;
});

await step("취소: PLANNED만, 취소 뒤 변경 불가, 동시 취소는 한 번만", async () => {
  await expect(403, call("qms.viewer", "POST", `audit-plans/${audit.id}/cancel`, { version: audit.version }), "viewer cannot cancel");
  const c = ok(await call("qms.engineer", "POST", `audit-plans/${audit.id}/cancel`, { version: audit.version }), "cancel");
  assert.equal(c.status, "CANCELLED");
  await expect(409, call("qms.engineer", "POST", `audit-plans/${audit.id}/cancel`, { version: c.version }), "cancel twice");
  await expect(409, call("qms.engineer", "PUT", `audit-plans/${audit.id}/auditors`, { body: { leadAuditorId: REVIEWER, auditors: QA }, version: c.version }), "replace after cancel");
  const race = ok(await create(base(no("B"))), "second audit");
  const results = await Promise.all([1, 2, 3].map(() => call("qms.engineer", "POST", `audit-plans/${race.id}/cancel`, { version: race.version })));
  assert.equal(results.filter((r) => r.status === 201).length, 1, JSON.stringify(results.map((r) => r.status)));
  assert.equal(results.filter((r) => r.status === 409).length, 2);
});

console.log(`internal-audit-plan-e2e: ${passed}/4 passed`);
