// packages/auth 단위 테스트 (WP2-b 1단계 검증). node --test 실행. LIVE_ISSUER 설정 시 실 Keycloak JWKS 검증 포함.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseClaims,
  mapRolesToPermissions,
  toLegacyRoleCode,
  MES_ROLE_PERMISSIONS,
  createVerifier,
  AxTokenError,
  hasRoleAtLeast,
  canAccess,
} from "../dist/index.js";

const BASE_PAYLOAD = {
  sub: "u-1",
  preferred_username: "hong.gd",
  name: "홍길동",
  company_code: "1000",
  plant_codes: ["P100"],
  roles: ["mes:supervisor", "mdm:viewer"],
  sensitivity_clearance: 2,
  aud: "ax-mes-api",
  iss: "http://localhost:8081/realms/ax-enterprise",
  exp: 9999999999,
};

test("parseClaims — 정상 페이로드 매핑", () => {
  const c = parseClaims(BASE_PAYLOAD);
  assert.equal(c.companyCode, "1000");
  assert.deepEqual(c.roles, ["mes:supervisor", "mdm:viewer"]);
  assert.equal(c.sensitivityClearance, 2);
  assert.deepEqual(c.aud, ["ax-mes-api"]);
});

test("parseClaims — 필수 클레임 누락 시 INVALID_CLAIMS", () => {
  assert.throws(
    () => parseClaims({ ...BASE_PAYLOAD, company_code: undefined }),
    (e) => e instanceof AxTokenError && e.code === "INVALID_CLAIMS",
  );
});

test("parseClaims — 비정상 clearance는 0으로 강등", () => {
  const c = parseClaims({ ...BASE_PAYLOAD, sensitivity_clearance: 99 });
  assert.equal(c.sensitivityClearance, 0);
});

test("mapRolesToPermissions — supervisor 권한셋", () => {
  const perms = mapRolesToPermissions({ roles: ["mes:supervisor"] }, MES_ROLE_PERMISSIONS);
  assert.ok(perms.includes("wo:*") && perms.includes("ncr:*"));
  assert.ok(!perms.includes("*"));
});

test("toLegacyRoleCode — 우선순위 매핑", () => {
  assert.equal(toLegacyRoleCode(["mes:admin"]), "ADMIN");
  assert.equal(toLegacyRoleCode(["mes:supervisor", "mes:operator"]), "MANAGER");
  assert.equal(toLegacyRoleCode(["mdm:viewer"]), "VIEWER");
});

test("hasRoleAtLeast — 상하관계", () => {
  const c = parseClaims(BASE_PAYLOAD);
  assert.equal(hasRoleAtLeast(c, "mes", "operator"), true);  // supervisor ≥ operator
  assert.equal(hasRoleAtLeast(c, "mes", "admin"), false);
});

test("canAccess — 민감도·플랜트 검사", () => {
  const c = parseClaims(BASE_PAYLOAD);
  assert.equal(canAccess(c, { sensitivity: 2, plantCode: "P100" }), true);
  assert.equal(canAccess(c, { sensitivity: 3 }), false);
  assert.equal(canAccess(c, { plantCode: "P999" }), false);
});

// ---------- 실 Keycloak JWKS 검증 (LIVE_ISSUER 환경변수 설정 시) ----------

const LIVE_ISSUER = process.env.LIVE_ISSUER;
test("verifyAxJwt — 실 Keycloak 서비스 토큰: 서명·발급자 검증 통과 후 규약대로 INVALID_CLAIMS", { skip: !LIVE_ISSUER }, async () => {
  // 서비스 계정(client_credentials) 토큰은 사용자 클레임(company_code)이 없다.
  // JWKS 서명·iss·exp 검증을 통과해야만 parseClaims 단계에 도달하므로,
  // INVALID_CLAIMS 발생 = 검증 파이프라인 정상 + 사용자 토큰 규약(08 §3) 시행의 증거다.
  // 사용자 토큰의 클레임 매핑 검증은 WP2-b 3단계 브라우저 E2E에서 수행한다.
  const res = await fetch(`${LIVE_ISSUER}/protocol/openid-connect/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials&client_id=ax-mes-api&client_secret=dev-only-secret-change-me",
  });
  const { access_token } = await res.json();
  const verify = createVerifier({ issuer: LIVE_ISSUER });
  await assert.rejects(
    () => verify(access_token),
    (e) => e instanceof AxTokenError && e.code === "INVALID_CLAIMS",
  );
});

test("verifyAxJwt — 위조 토큰 거부", { skip: !LIVE_ISSUER }, async () => {
  const verify = createVerifier({ issuer: LIVE_ISSUER });
  await assert.rejects(
    () => verify("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.invalid"),
    (e) => e instanceof AxTokenError,
  );
});
