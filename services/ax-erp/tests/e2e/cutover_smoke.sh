#!/usr/bin/env bash
set -euo pipefail

# AX-Platform 통합 환경(Keycloak ax-enterprise + AX-WMS :4030 + AX-ERP Rust :4020) Cutover Smoke 검증 스크립트
# 사용법:
#   ERP_URL=http://127.0.0.1:4020 \
#   WMS_URL=http://127.0.0.1:4030 \
#   KEYCLOAK_ISSUER=http://127.0.0.1:8081/realms/ax-enterprise \
#   TOKEN="<Keycloak 발급 Bearer JWT>" \
#   ./services/tests/e2e/cutover_smoke.sh

ERP_URL="${ERP_URL:-http://127.0.0.1:4020}"
WMS_URL="${WMS_URL:-http://127.0.0.1:4030}"
KEYCLOAK_ISSUER="${KEYCLOAK_ISSUER:-http://127.0.0.1:8081/realms/ax-enterprise}"
TOKEN="${TOKEN:-}"

pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1" >&2; exit 1; }

echo "[1/4] Checking Keycloak JWKS reachability..."
JWKS_CODE="$(curl -sS -o /dev/null -w "%{http_code}" "${KEYCLOAK_ISSUER%/}/protocol/openid-connect/certs" || true)"
[[ "${JWKS_CODE}" == "200" ]] || fail "Keycloak JWKS HTTP ${JWKS_CODE} (${KEYCLOAK_ISSUER})"
pass "Keycloak JWKS reachable (200)"

echo "[2/4] Checking AX-ERP (:4020) and AX-WMS (:4030) /api/v1/health..."
ERP_HEALTH="$(curl -sS -o /dev/null -w "%{http_code}" "${ERP_URL}/api/v1/health" || true)"
[[ "${ERP_HEALTH}" == "200" ]] || fail "AX-ERP /api/v1/health HTTP ${ERP_HEALTH}"
pass "AX-ERP /api/v1/health (200)"

WMS_HEALTH="$(curl -sS -o /dev/null -w "%{http_code}" "${WMS_URL}/api/v1/health" || true)"
[[ "${WMS_HEALTH}" == "200" ]] || fail "AX-WMS /api/v1/health HTTP ${WMS_HEALTH}"
pass "AX-WMS /api/v1/health (200)"

echo "[3/4] Checking fail-closed auth (missing JWT -> 401)..."
UNAUTH_CODE="$(curl -sS -o /dev/null -w "%{http_code}" "${ERP_URL}/api/v1/customers" || true)"
[[ "${UNAUTH_CODE}" == "401" ]] || fail "Expected 401 without JWT, got ${UNAUTH_CODE}"
pass "Unauthenticated /api/v1/customers rejected (401)"

echo "[4/4] Checking real Keycloak Bearer JWT against AX-ERP..."
if [[ -z "${TOKEN}" ]]; then
  echo "SKIP: TOKEN 미지정 (발급된 Keycloak JWT로 재실행하면 인증 통과까지 확인)"
else
  AUTH_CODE="$(curl -sS -o /dev/null -w "%{http_code}" -H "Authorization: Bearer ${TOKEN}" "${ERP_URL}/api/v1/customers?page=1&size=1" || true)"
  [[ "${AUTH_CODE}" == "200" ]] || fail "Expected 200 with Keycloak JWT, got ${AUTH_CODE}"
  pass "Authenticated /api/v1/customers accepted (200)"
fi

echo "CUTOVER SMOKE COMPLETE"
