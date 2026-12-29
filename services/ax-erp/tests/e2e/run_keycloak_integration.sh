#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVICES_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
COMPOSE_FILE="${SCRIPT_DIR}/docker-compose.keycloak.yml"
PG_CONTAINER="ax-erp-int-pg"
KC_ISSUER="http://127.0.0.1:18081/realms/ax-enterprise"
TOKEN_URL="${KC_ISSUER}/protocol/openid-connect/token"
API_PORT=4021
API_URL="http://127.0.0.1:${API_PORT}"
API_PID=""

cleanup() {
  if [[ -n "${API_PID}" ]]; then
    kill "${API_PID}" >/dev/null 2>&1 || true
    wait "${API_PID}" >/dev/null 2>&1 || true
  fi
  docker compose -f "${COMPOSE_FILE}" down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "[1/5] Building ax-erp-api..."
cargo build --manifest-path "${SERVICES_DIR}/Cargo.toml" --bin ax-erp-api

echo "[2/5] Starting PostgreSQL 16 + Keycloak 26 (ax-enterprise realm)..."
docker compose -f "${COMPOSE_FILE}" up -d --wait postgres-int
docker compose -f "${COMPOSE_FILE}" up -d keycloak-int

echo "[3/5] Applying SQL migrations and waiting for Keycloak JWKS..."
for _ in $(seq 1 15); do
  if docker exec "${PG_CONTAINER}" psql -h 127.0.0.1 -U erp_e2e -d axedp_e2e -c "SELECT 1" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

docker exec -i "${PG_CONTAINER}" psql -h 127.0.0.1 -v ON_ERROR_STOP=1 -U erp_e2e -d axedp_e2e < "${SERVICES_DIR}/migrations/0001_wave1_o2c.sql" >/dev/null
docker exec -i "${PG_CONTAINER}" psql -h 127.0.0.1 -v ON_ERROR_STOP=1 -U erp_e2e -d axedp_e2e < "${SERVICES_DIR}/migrations/0002_procurement_mm.sql" >/dev/null
docker exec -i "${PG_CONTAINER}" psql -h 127.0.0.1 -v ON_ERROR_STOP=1 -U erp_e2e -d axedp_e2e < "${SERVICES_DIR}/migrations/0003_inventory_lot.sql" >/dev/null

KC_READY=0
for _ in $(seq 1 90); do
  CODE="$(curl -s -o /dev/null -w "%{http_code}" "${KC_ISSUER}/protocol/openid-connect/certs" 2>/dev/null || true)"
  if [[ "${CODE}" == "200" ]]; then
    KC_READY=1
    break
  fi
  sleep 1
done
if [[ "${KC_READY}" != "1" ]]; then
  echo "FAIL: Keycloak JWKS did not become ready" >&2
  docker logs ax-erp-int-kc --tail 40 >&2 || true
  exit 1
fi
echo "PASS: Real Keycloak JWKS ready (200)"

echo "[4/5] Starting ax-erp-api on :${API_PORT}..."
DATABASE_URL="postgresql://erp_e2e:erp_e2e_password@127.0.0.1:15439/axedp_e2e" \
PORT="${API_PORT}" \
AUTH_REQUIRED=true \
KEYCLOAK_ISSUER="${KC_ISSUER}" \
KEYCLOAK_AUDIENCE="ax-erp-api" \
RUST_LOG="ax_erp_api=warn" \
"${SERVICES_DIR}/target/debug/ax-erp-api" &
API_PID=$!

for _ in $(seq 1 30); do
  if [[ "$(curl -s -o /dev/null -w "%{http_code}" "${API_URL}/health" 2>/dev/null || true)" == "200" ]]; then
    break
  fi
  sleep 0.5
done

echo "[5/5] Fetching real Keycloak tokens & verifying API + RBAC..."
ADMIN_RESP="$(curl -sS -X POST "${TOKEN_URL}" \
  -d "grant_type=password" -d "client_id=ax-erp-cli" \
  -d "username=erp-admin" -d "password=e2e-admin-pass")"
ADMIN_TOKEN="$(echo "${ADMIN_RESP}" | jq -r '.access_token // empty')"
VIEWER_RESP="$(curl -sS -X POST "${TOKEN_URL}" \
  -d "grant_type=password" -d "client_id=ax-erp-cli" \
  -d "username=erp-viewer" -d "password=e2e-viewer-pass")"
VIEWER_TOKEN="$(echo "${VIEWER_RESP}" | jq -r '.access_token // empty')"

[[ -n "${ADMIN_TOKEN}" ]] || { echo "FAIL: could not fetch admin token: ${ADMIN_RESP}" >&2; exit 1; }
[[ -n "${VIEWER_TOKEN}" ]] || { echo "FAIL: could not fetch viewer token: ${VIEWER_RESP}" >&2; exit 1; }
echo "PASS: Issued real Keycloak RS256 JWTs for erp-admin and erp-viewer"

assert_code() {
  local label="$1" expected="$2" actual="$3"
  if [[ "${actual}" != "${expected}" ]]; then
    echo "FAIL: ${label} (expected ${expected}, got ${actual})" >&2
    exit 1
  fi
  echo "PASS: ${label} (${actual})"
}

assert_code "GET /health (public)" "200" "$(curl -sS -o /dev/null -w "%{http_code}" "${API_URL}/health")"
assert_code "GET /customers (no token)" "401" "$(curl -sS -o /dev/null -w "%{http_code}" "${API_URL}/customers")"
assert_code "GET /customers (real Keycloak erp-admin JWT)" "200" \
  "$(curl -sS -o /dev/null -w "%{http_code}" -H "Authorization: Bearer ${ADMIN_TOKEN}" "${API_URL}/customers")"
assert_code "POST /customers (real Keycloak erp-admin JWT)" "201" \
  "$(curl -sS -o /dev/null -w "%{http_code}" -X POST -H "Authorization: Bearer ${ADMIN_TOKEN}" -H "Content-Type: application/json" \
    -d '{"customerName":"KC Real Customer","companyCode":"AX01"}' "${API_URL}/customers")"
assert_code "POST /invoices (real Keycloak erp-viewer JWT -> RBAC 403)" "403" \
  "$(curl -sS -o /dev/null -w "%{http_code}" -X POST -H "Authorization: Bearer ${VIEWER_TOKEN}" -H "Content-Type: application/json" \
    -d '{"salesOrderId":"00000000-0000-0000-0000-000000000000"}' "${API_URL}/invoices")"

echo "REAL KEYCLOAK 26 + POSTGRESQL 16 INTEGRATION CHECKS PASSED"
