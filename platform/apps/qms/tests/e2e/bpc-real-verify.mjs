// B-PC 실 Keycloak + 실 PostgreSQL 기반 H-01(OIDC SoD)·H-04(P9 AI)·H-05(P10 알림) 통합 검증 스크립트다.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4070/api/v1";
const KC = process.env.KEYCLOAK_BASE ?? "http://localhost:8081";
const REALM = process.env.KEYCLOAK_REALM ?? "ax-enterprise";
const CLIENT_ID = process.env.QMS_TOKEN_CLIENT ?? "ax-qms-api";
const USER_PW = process.env.QMS_ACTOR_PASSWORD;
if (!USER_PW) throw new Error("Set QMS_ACTOR_PASSWORD env var");

const tokenCache = {};
async function getRealToken(username) {
  if (tokenCache[username]) return tokenCache[username];
  const form = new URLSearchParams({
    grant_type: "password",
    client_id: CLIENT_ID,
    username,
    password: USER_PW,
    scope: "openid",
  });
  const res = await fetch(`${KC}/realms/${REALM}/protocol/openid-connect/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const data = await res.json();
  assert.ok(res.ok && data.access_token, `Keycloak 토큰 발급 실패(${username}): HTTP ${res.status} ${JSON.stringify(data)}`);
  tokenCache[username] = data.access_token;
  return data.access_token;
}

async function call(user, method, path, { body, version } = {}) {
  const headers = { authorization: `Bearer ${await getRealToken(user)}` };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const ct = res.headers.get("content-type") ?? "";
  return { status: res.status, body: ct.includes("json") ? await res.json() : await res.text() };
}

let passed = 0;
async function step(label, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${label}`);
}

const run = Date.now().toString(36);
let spec;

console.log("=== B-PC 실 Keycloak QMS 통합 검증 (H-01 · H-04 · H-05) ===");

await step("H-01-1: 실 Keycloak 5-actor 토큰 발급 및 분리 sub 확인", async () => {
  const users = ["qms.engineer", "qms.reviewer", "qms.approver", "qms.inspector", "qms.viewer"];
  const subs = new Set();
  for (const u of users) {
    const t = await getRealToken(u);
    const payload = JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString("utf8"));
    assert.ok(payload.sub && payload.company_code, `${u} 필수 클레임 누락`);
    subs.add(payload.sub);
  }
  assert.equal(subs.size, 5, "5명의 sub가 모두 달라야 함");
});

await step("H-01-2: 검사기준 생성 → submit → 자기 review 403(SoD) → reviewer 승인 → approver 활성화", async () => {
  const created = await call("qms.engineer", "POST", "inspection-specifications", {
    body: {
      code: `BPC-SPEC-${run}`,
      revision: "1",
      inspectionType: "FINAL",
      effectiveFrom: "2026-12-06",
      characteristics: [{ code: "DIM-1", name: "외경", valueType: "NUMERIC", required: true, lowerSpecLimit: "9.5", upperSpecLimit: "10.5", unit: "mm" }],
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  spec = created.body;

  const sub = await call("qms.engineer", "POST", `inspection-specifications/${spec.id}/submit`, { version: spec.version });
  assert.ok(sub.status >= 200 && sub.status < 300, JSON.stringify(sub.body));
  spec = sub.body;

  const selfReview = await call("qms.engineer", "POST", `inspection-specifications/${spec.id}/review`, {
    version: spec.version,
    body: { result: "APPROVED", comment: "self" },
  });
  assert.equal(selfReview.status, 403, `SoD 위반은 403이어야 함: ${selfReview.status}`);

  const rev = await call("qms.reviewer", "POST", `inspection-specifications/${spec.id}/review`, {
    version: spec.version,
    body: { result: "APPROVED", comment: "B-PC real Keycloak review" },
  });
  assert.ok(rev.status >= 200 && rev.status < 300, JSON.stringify(rev.body));
  spec = rev.body;

  const act = await call("qms.approver", "POST", `inspection-specifications/${spec.id}/activate`, {
    version: spec.version,
    body: { comment: "B-PC real Keycloak activate" },
  });
  assert.ok(act.status >= 200 && act.status < 300, JSON.stringify(act.body));
  assert.equal(act.body.status, "ACTIVE");
});

await step("H-01-3: NCR 생성 + 역할 경계(검사원 불만 조회 403, 조회자 200)", async () => {
  const ncr = await call("qms.engineer", "POST", "nonconformances", {
    body: {
      sourceType: "PROCESS",
      severity: "MAJOR",
      description: `B-PC 실Keycloak 검증 NCR ${run}`,
      affectedReference: { sourceSystem: "MES", referenceType: "LOT", referenceId: `LOT-${run}` },
    },
  });
  assert.equal(ncr.status, 201, JSON.stringify(ncr.body));
  const insp = await call("qms.inspector", "GET", "complaints");
  assert.equal(insp.status, 403, `검사원 불만 조회는 403: ${insp.status}`);
  const view = await call("qms.viewer", "GET", "complaints");
  assert.equal(view.status, 200, `조회자 불만 조회는 200: ${view.status}`);
});

await step("H-04: P9 AI-assistant 상태 및 실/Mock 질의 확인", async () => {
  const st = await call("qms.engineer", "GET", "assistant/status");
  assert.equal(st.status, 200, JSON.stringify(st.body));
  console.log(`    -> assistant status: enabled=${st.body.enabled}, provider=${st.body.provider ?? "none"}`);
  if (st.body.enabled) {
    const ask = await call("qms.engineer", "POST", "assistant/questions", {
      body: { question: `B-PC 실Keycloak 검증 NCR ${run} 현황 요약해줘` },
    });
    assert.equal(ask.status, 201, JSON.stringify(ask.body));
    assert.ok(ask.body.id && typeof ask.body.answer === "string" && ask.body.answer.length > 0);
    console.log(`    -> assistant answer(${st.body.provider}): records=${ask.body.recordCount}, citations=${ask.body.citations?.length ?? 0}, latencyMs=${ask.body.latencyMs}`);
  } else {
    const ask = await call("qms.engineer", "POST", "assistant/questions", { body: { question: "현황" } });
    assert.equal(ask.status, 503, "비활성 시 503이어야 함");
  }
});

await step("H-05: P10 알림 상태·이력 권한 및 조회 확인", async () => {
  const insp = await call("qms.inspector", "GET", "notifications/status");
  assert.equal(insp.status, 403, "검사원은 알림 상태 403");
  const st = await call("qms.viewer", "GET", "notifications/status");
  assert.equal(st.status, 200, JSON.stringify(st.body));
  const list = await call("qms.viewer", "GET", "notifications/deliveries");
  assert.equal(list.status, 200, JSON.stringify(list.body));
  console.log(`    -> notifications channels=${JSON.stringify(st.body.channels)}, deliveries=${list.body.length}`);
});

console.log(`=== 완료: PASS=${passed} FAIL=0 ===`);
