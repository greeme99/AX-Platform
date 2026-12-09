// AI 초안·해석(DEC-QMS-WEB-047)을 mock 공급자로 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
// 활성 API(ASSISTANT_PROVIDER=mock, 기본 4071)와 비활성 API(기본 4070)가 필요하다.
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
const KEY = `zq${run}`;
const PRODUCT = "0190f5f8-7c20-7000-8000-00000000a004";
const FAKE = "NCR:00000000-0000-0000-0000-000000000000";
let capaDraft, qa;

await step("비활성 API: 초안·해석 503", async () => {
  await expect(503, call("qms.engineer", "POST", "assistant/drafts", { body: { kind: "CAPA_8D", situation: "납땜 불량 다발" }, api: OFF }), "off draft");
  await expect(503, call("qms.engineer", "POST", "assistant/insights", { body: { kind: "BRIEFING" }, api: OFF }), "off insight");
});

await step("입력 검증: 알 수 없는 kind·짧은 상황·기간 형식 400", async () => {
  await expect(400, call("qms.engineer", "POST", "assistant/drafts", { body: { kind: "NOPE", situation: "충분히 긴 설명" } }), "kind");
  await expect(400, call("qms.engineer", "POST", "assistant/drafts", { body: { kind: "CAPA_8D", situation: "짧음" } }), "short");
  await expect(400, call("qms.engineer", "POST", "assistant/insights", { body: { kind: "COPQ", from: "2026-13" } }), "period");
});

await step("유사 사례: 고유 키워드 NCR·불만 생성 후 CAPA 8D 초안 인용 검증", async () => {
  ok(await call("qms.engineer", "POST", "nonconformances", { body: { sourceType: "PROCESS", severity: "MAJOR", description: `${KEY} 납땜 브리지 다발`, affectedReference: { sourceSystem: "MES", referenceType: "LOT", referenceId: `L-${run}` } } }), "ncr");
  ok(await call("qms.engineer", "POST", "complaints", { body: { complaintNo: `CQ-${run}`, customerCode: `CUST${run}`, productId: PRODUCT, description: `${KEY} 고객 CUST${run} 필드 불량`, quantity: "1", severity: "MAJOR", receivedAt: new Date().toISOString() } }), "complaint");
  capaDraft = ok(await call("qms.engineer", "POST", "assistant/drafts", { body: { kind: "CAPA_8D", situation: `${KEY} 납땜 불량 재발` } }), "draft");
  assert.equal(capaDraft.kind, "CAPA_8D");
  assert.match(capaDraft.answer, /^초안\(CAPA_8D\)/);
  assert.ok(capaDraft.recordCount >= 2, `records ${capaDraft.recordCount}`);
  assert.ok(capaDraft.citations.length >= 1);
  assert.deepEqual(capaDraft.droppedCitations, [FAKE]);
  assert.ok(!capaDraft.answer.includes(FAKE));
});

await step("초안 범위: inspector는 불만(열람 역할 전용)을 사례로 받지 않는다", async () => {
  const d = ok(await call("qms.inspector", "POST", "assistant/drafts", { body: { kind: "COMPLAINT_REPLY", situation: `${KEY} 필드 불량 회신` } }), "insp draft");
  assert.ok(d.citations.every((c) => c.type !== "COMPLAINT"));
});

await step("사례 없음: 상황 설명만으로 초안 생성(공급자 호출)", async () => {
  const d = ok(await call("qms.engineer", "POST", "assistant/drafts", { body: { kind: "FINDING_TEXT", situation: `zzunmatched${run} qqzz${run}` } }), "nomatch");
  assert.equal(d.recordCount, 0);
  assert.match(d.answer, /^초안\(FINDING_TEXT\)/);
});

await step("NCR 코드 추천: 카탈로그 밖 코드 제거, 카탈로그 없는 회사 422", async () => {
  ok(await call("qms.engineer", "POST", "defect-catalog", { body: { kind: "DEFECT", code: `AI-${run.toUpperCase()}`, name: "AI 테스트 불량" } }), "catalog");
  const d = ok(await call("qms.engineer", "POST", "assistant/drafts", { body: { kind: "NCR_CODE", situation: "납땜 브리지가 보임" } }), "code");
  assert.equal(d.suggestions.length, 1);
  assert.deepEqual(d.droppedCitations, ["ZZ-NOT-IN-CATALOG"]);
  await expect(422, call("qms.engineer", "POST", "assistant/drafts", { body: { kind: "NCR_CODE", situation: "납땜 브리지가 보임" }, company: `E${run}` }), "no catalog");
});

await step("공급자 실패 502(대화 기록 없음)", async () => {
  await expect(502, call("qms.engineer", "POST", "assistant/drafts", { body: { kind: "CAPA_8D", situation: "__FAIL__ 실패 경로 확인" } }), "fail");
});

await step("해석: BRIEFING·COPQ는 facts 숫자 외 표시, inspector 403, SPC 코드 누락 422·없는 특성 404", async () => {
  const b = ok(await call("qms.engineer", "POST", "assistant/insights", { body: { kind: "BRIEFING" } }), "briefing");
  assert.match(b.answer, /^요약\(BRIEFING\)/);
  assert.deepEqual(b.unverifiedNumbers, ["987654"]);
  assert.match(b.facts, /NCR 상태별/);
  const c = ok(await call("qms.viewer", "POST", "assistant/insights", { body: { kind: "COPQ" } }), "copq");
  assert.ok(c.unverifiedNumbers.includes("987654"));
  assert.ok(!/CUST/.test(c.facts));
  await expect(403, call("qms.inspector", "POST", "assistant/insights", { body: { kind: "BRIEFING" } }), "insp briefing");
  await expect(422, call("qms.engineer", "POST", "assistant/insights", { body: { kind: "SPC" } }), "spc missing");
  await expect(404, call("qms.engineer", "POST", "assistant/insights", { body: { kind: "SPC", specificationCode: `NO-${run}`, characteristicCode: "X" } }), "spc unknown");
});

await step("해석: SPC 특성이 있으면 facts에 관리도 정보", async () => {
  const chars = ok(await call("qms.engineer", "GET", "spc/characteristics"), "chars");
  if (!chars.length) { console.log("    (SPC 특성 없음 — 건너뜀)"); return; }
  const s = ok(await call("qms.inspector", "POST", "assistant/insights", { body: { kind: "SPC", specificationCode: chars[0].specificationCode, characteristicCode: chars[0].characteristicCode } }), "spc");
  assert.match(s.facts, /관리도/);
  assert.deepEqual(s.unverifiedNumbers, ["987654"]);
});

await step("사용 표시: 본인 초안만, 재호출 동일, 질의응답 422, 타인 404, 목록에 kind·usedAt", async () => {
  const u = ok(await call("qms.engineer", "POST", `assistant/conversations/${capaDraft.id}/use`), "use");
  assert.ok(u.usedAt);
  const again = ok(await call("qms.engineer", "POST", `assistant/conversations/${capaDraft.id}/use`), "use again");
  assert.equal(again.usedAt, u.usedAt);
  await expect(404, call("qms.reviewer", "POST", `assistant/conversations/${capaDraft.id}/use`), "other");
  qa = ok(await call("qms.engineer", "POST", "assistant/questions", { body: { question: `${KEY} 불량` } }), "qa");
  await expect(422, call("qms.engineer", "POST", `assistant/conversations/${qa.id}/use`), "qa use");
  const list = ok(await call("qms.engineer", "GET", "assistant/conversations"), "list");
  const row = list.find((r) => r.id === capaDraft.id);
  assert.equal(row.kind, "CAPA_8D");
  assert.ok(row.usedAt);
  assert.equal(list.find((r) => r.id === qa.id).kind, "QA");
});

console.log(`\nassistant-ai E2E: ${passed} steps passed`);
