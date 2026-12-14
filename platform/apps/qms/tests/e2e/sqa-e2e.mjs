// 협력사 감사(SQA, DEC-QMS-WEB-049-7)를 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user) => (tokens[user] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=1000`)).json()).access_token);
const portalToken = async (supplier) => (await (await fetch(`${IDP}/__portal-token?${new URLSearchParams({ supplier })}`)).json()).access_token;
async function send(tk, method, path, { body, version } = {}) {
  const headers = { authorization: `Bearer ${tk}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : null };
}
const call = async (user, ...rest) => send(await token(user), ...rest);
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const S = `SQ${run}`, NO = `SA-${run}`;
const DAY = 86400000;
const due = () => new Date(Date.now() + 14 * DAY).toISOString();
let audit;
const refresh = async () => (audit = ok(await call("qms.viewer", "GET", `supplier-audits/${audit.id}`), "get"));
const act = async (user, path, body, expectStatus) => {
  const r = await call(user, "POST", `supplier-audits/${audit.id}/${path}`, { body, version: audit.version });
  if (expectStatus) { assert.equal(r.status, expectStatus, `${path}: ${JSON.stringify(r.body)}`); return r.body; }
  audit = ok(r, path); return audit;
};

await step("준비: 협력사 등록, 감사 계획(권한·중복·미등록 협력사)", async () => {
  ok(await call("qms.engineer", "POST", "suppliers", { body: { code: S, name: `감사 대상 ${S}` } }), "supplier");
  const body = { auditNo: NO, supplierCode: S, title: "정기 현장 감사", scope: "도금 공정과 출하 검사", plannedDate: "2027-01-20" };
  await expect(403, call("qms.reviewer", "POST", "supplier-audits", { body }), "reviewer cannot plan");
  await expect(404, call("qms.engineer", "POST", "supplier-audits", { body: { ...body, auditNo: `${NO}-X`, supplierCode: `NO${run}` } }), "unknown supplier");
  await expect(400, call("qms.engineer", "POST", "supplier-audits", { body: { ...body, auditNo: "A".repeat(41) } }), "auditNo too long");
  await expect(422, call("qms.engineer", "POST", "supplier-audits", { body: { ...body, auditNo: `${NO}-D`, plannedDate: "2026-13-45" } }), "impossible date");
  audit = ok(await call("qms.engineer", "POST", "supplier-audits", { body }), "create");
  assert.equal(audit.status, "PLANNED"); assert.equal(audit.checklist.length, 10); assert.equal(audit.findings.length, 0);
  await expect(409, call("qms.engineer", "POST", "supplier-audits", { body }), "duplicate no");
  const list = ok(await call("qms.viewer", "GET", `supplier-audits?supplierCode=${S}`), "list");
  assert.ok(list.some((a) => a.id === audit.id));
});

await step("실시 전에는 판정할 수 없고, 시작 후 부분 판정으로는 완료할 수 없다", async () => {
  await act("qms.engineer", "checklist/Q01", { result: "CONFORM" }, 409);
  await act("qms.engineer", "start");
  assert.equal(audit.status, "IN_PROGRESS");
  await act("qms.engineer", "checklist/Q01", { result: "NONCONFORM" }, 422); // 부적합은 메모 필요
  await act("qms.engineer", "checklist/Q99", { result: "CONFORM" }, 404);
  await act("qms.engineer", "checklist/Q01", { result: "NONCONFORM", note: "도금 두께 기록 누락" });
  await act("qms.engineer", "complete", undefined, 422);
});

await step("지적 규칙: 적합 문항의 MAJOR 불가, 근거 없는 조항 불가, 부적합 문항은 판정 유지", async () => {
  await act("qms.engineer", "checklist/Q02", { result: "OBSERVATION", note: "교육 기록 서식 개선 여지" });
  await act("qms.engineer", "checklist/Q03", { result: "NONCONFORM", note: "교정 만료 장비 사용" });
  await act("qms.engineer", "checklist/Q04", { result: "CONFORM" });
  await act("qms.engineer", "findings", { checklistCode: "Q04", grade: "MAJOR", description: "적합 문항" }, 422);
  await act("qms.engineer", "findings", { grade: "MINOR", description: "조항 없음" }, 422);
  await act("qms.engineer", "findings", { checklistCode: "Q01", grade: "MAJOR", description: "두께 검사 기록이 3개월 누락" });
  await act("qms.engineer", "findings", { checklistCode: "Q03", grade: "MINOR", description: "교정 만료 게이지 2종" });
  await act("qms.engineer", "findings", { checklistCode: "Q02", grade: "OBSERVATION", description: "서식 개선 권고" });
  assert.deepEqual(audit.findings.map((f) => f.no), [`${NO}-F01`, `${NO}-F02`, `${NO}-F03`]);
  await act("qms.engineer", "checklist/Q01", { result: "CONFORM" }, 422); // MAJOR 지적이 걸림
  for (const c of ["Q05", "Q06", "Q07", "Q08", "Q09", "Q10"]) await act("qms.engineer", `checklist/${c}`, { result: "NA" });
});

await step("낡은 버전은 409, 부적합 문항에 지적이 없으면 완료 불가", async () => {
  const stale = audit.version - 1;
  await expect(409, call("qms.engineer", "POST", `supplier-audits/${audit.id}/checklist/Q05`, { body: { result: "CONFORM" }, version: stale }), "stale version");
  // Q09를 부적합으로 바꾸면 MAJOR·MINOR 지적이 없어 완료할 수 없다.
  await act("qms.engineer", "checklist/Q09", { result: "NONCONFORM", note: "출하 검사 기록 없음" });
  const msg = await act("qms.engineer", "complete", undefined, 422);
  assert.match(msg.detail ?? JSON.stringify(msg), /Q09/);
  await act("qms.engineer", "findings", { checklistCode: "Q09", grade: "MINOR", description: "출하 검사 기록 일부 누락" });
  await act("qms.engineer", "complete");
  assert.equal(audit.status, "COMPLETED");
  await act("qms.engineer", "findings", { checklistCode: "Q09", grade: "MINOR", description: "완료 후 추가" }, 409);
});

await step("지적→SCAR: OBSERVATION·과거 기한 거부, 성공 시 SCAR·협력사 알림, 재전환 409", async () => {
  const [f1, f2, f3, f4] = audit.findings;
  assert.equal(f3.grade, "OBSERVATION");
  await act("qms.engineer", `findings/${f3.no}/scar`, { dueAt: due() }, 422);
  await act("qms.engineer", `findings/${f1.no}/scar`, { dueAt: new Date(Date.now() - DAY).toISOString() }, 422);
  await act("qms.engineer", `findings/${f1.no}/scar`, { dueAt: due() }); // 이후 audit 갱신
  const first = audit.findings.find((f) => f.no === f1.no);
  assert.equal(first.scarNo, `S-${f1.no}`);
  const scar = ok(await call("qms.viewer", "GET", `scars/${first.scarId}`), "scar");
  assert.equal(scar.supplierCode, S); assert.equal(scar.status, "ISSUED"); assert.match(scar.description, new RegExp(NO));
  await act("qms.engineer", `findings/${f1.no}/scar`, { dueAt: due() }, 409);
  const inbox = ok(await send(await portalToken(S), "GET", "portal/messages"), "inbox");
  assert.ok(inbox.items.some((m) => m.link === `/scars/${first.scarId}`), "협력사 수신함에 SCAR 알림");
  // 같은 version으로 두 지적을 동시에 전환하면 하나만 성공한다.
  const v = audit.version;
  const race = await Promise.all([f2, f4].map((f) => call("qms.engineer", "POST", `supplier-audits/${audit.id}/findings/${f.no}/scar`, { body: { dueAt: due() }, version: v })));
  assert.equal(race.filter((r) => r.status === 409).length, 1, "나머지는 version 충돌");
  assert.equal(race.filter((r) => r.status < 300).length, 1, JSON.stringify(race.map((r) => r.status)));
  await refresh();
  const left = audit.findings.find((f) => (f.no === f2.no || f.no === f4.no) && !f.scarId);
  await act("qms.engineer", `findings/${left.no}/scar`, { dueAt: due() });
  assert.ok(audit.findings.filter((f) => f.grade !== "OBSERVATION").every((f) => f.scarId));
});

await step("종결: 역할·직무분리, SCAR 종결 전 불가, 모두 종결 후 승인자가 종결", async () => {
  await act("qms.engineer", "close", undefined, 403); // 승인자 역할 아님
  await act("qms.approver", "close", undefined, 422); // SCAR 미종결
  for (const f of audit.findings.filter((x) => x.scarId)) {
    let scar = ok(await call("qms.viewer", "GET", `scars/${f.scarId}`), "scar");
    scar = ok(await call("qms.engineer", "POST", `scars/${scar.id}/response`, { body: { containment: "격리", rootCause: "절차 미준수", correctiveAction: "절차 교육" }, version: scar.version }), "respond");
    ok(await call("qms.reviewer", "POST", `scars/${scar.id}/review`, { body: { result: "ACCEPTED" }, version: scar.version }), "accept");
  }
  await act("qms.approver", "close");
  assert.equal(audit.status, "CLOSED"); assert.equal(audit.closedBy.length > 0, true);
  await act("qms.engineer", "start", undefined, 409);
  const list = ok(await call("qms.viewer", "GET", `supplier-audits?status=CLOSED&supplierCode=${S}`), "closed list");
  assert.ok(list.some((a) => a.id === audit.id));
});

await step("직무분리: 감사를 시작·완료만 한 다중 역할자(allrounder)도 자기 감사를 종결할 수 없다", async () => {
  audit = ok(await call("qms.engineer", "POST", "supplier-audits", { body: { auditNo: `${NO}-B`, supplierCode: S, title: "직무분리", scope: "s", plannedDate: "2027-02-01" } }), "create2");
  await act("qms.allrounder", "start");
  for (let i = 1; i <= 10; i++) await act("qms.engineer", `checklist/Q${String(i).padStart(2, "0")}`, { result: "CONFORM" });
  await act("qms.allrounder", "complete");
  await act("qms.allrounder", "close", undefined, 403);
  await act("qms.approver", "close");
  assert.equal(audit.status, "CLOSED");
});

console.log(`sqa-e2e: ${passed} steps passed`);
