#!/usr/bin/env bash
# Wave 2 W2-4. MES WP2(SSO)·WP3(Gateway) 런타임 게이트 검증 (09 문서 성공기준 2·3, 06 ADR-006).
# 인증 모드별로 검증 항목이 달라지므로 현재 모드를 먼저 판정한 뒤 해당 항목만 실행한다.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
[ -f "$HERE/.env.dev" ] && { set -a; . "$HERE/.env.dev"; set +a; }

MES_DIRECT="${MES_BASE:-http://localhost:4000/api}"
GATEWAY="${GATEWAY_BASE:-http://localhost:8080}"
KC="${KEYCLOAK_BASE:-http://localhost:8081}"
REALM="${KEYCLOAK_REALM:-ax-enterprise}"
KC_CLIENT="${KEYCLOAK_CLIENT:-mes-portal}"
KC_USER="${AX_DEV_USER:-greeme}"
KC_PASS="${AX_DEV_PASSWORD:?Set AX_DEV_PASSWORD}"
PROBE_PATH="${PROBE_PATH:-work-centers}"

PASS=0; FAIL=0; SKIP=0
ok()   { PASS=$((PASS+1)); printf '  PASS  %s\n' "$1"; }
ng()   { FAIL=$((FAIL+1)); printf '  FAIL  %s :: %s\n' "$1" "$2"; }
skip() { SKIP=$((SKIP+1)); printf '  SKIP  %s :: %s\n' "$1" "$2"; }
step() { printf '\n=== %s ===\n' "$1"; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

step "0. 대상 확인"
if [ "$(code "$MES_DIRECT/$PROBE_PATH")" = "000" ]; then
  ng "MES 응답" "미기동 ($MES_DIRECT)"; exit 1
fi
ok "MES 응답 ($MES_DIRECT)"

NO_TOKEN=$(code "$MES_DIRECT/$PROBE_PATH")
if [ "$NO_TOKEN" = "401" ]; then
  MODE="oidc"
else
  MODE="dual"
fi
echo "  판정된 인증 모드 = $MODE (무토큰 응답 $NO_TOKEN)"

step "1. WP2 SSO — 토큰 발급"
TOKEN=""
if [ "$(code "$KC/realms/$REALM/.well-known/openid-configuration")" = "200" ]; then
  ok "Keycloak realm 응답"
  TOKEN=$(curl -s -X POST "$KC/realms/$REALM/protocol/openid-connect/token" \
    -H 'content-type: application/x-www-form-urlencoded' \
    -d "grant_type=password&client_id=$KC_CLIENT&username=$KC_USER&password=$KC_PASS" \
    | python3 -c "import sys,json;print(json.load(sys.stdin).get('access_token',''))" 2>/dev/null)
  [ -n "$TOKEN" ] && ok "액세스 토큰 발급 ($KC_USER)" || ng "토큰 발급" "client=$KC_CLIENT 설정과 사용자 계정을 확인한다"
else
  skip "Keycloak" "미기동 ($KC). WP2 검증은 건너뛴다"
fi

step "2. WP2 SSO — 서비스 검증"
if [ "$MODE" = "oidc" ]; then
  [ "$NO_TOKEN" = "401" ] && ok "무토큰 요청 401 차단" || ng "무토큰 차단" "실제=$NO_TOKEN"
  BAD=$(code -H "authorization: Bearer invalid.token.value" "$MES_DIRECT/$PROBE_PATH")
  [ "$BAD" = "401" ] && ok "위조 토큰 401 차단" || ng "위조 토큰 차단" "실제=$BAD"
  if [ -n "$TOKEN" ]; then
    GOOD=$(code -H "authorization: Bearer $TOKEN" "$MES_DIRECT/$PROBE_PATH")
    [ "$GOOD" = "200" ] && ok "정상 토큰 200 통과" || ng "정상 토큰 통과" "실제=$GOOD"
  else
    skip "정상 토큰 통과" "토큰 미발급"
  fi
else
  skip "무토큰 차단" "dual 모드는 무토큰을 의도적으로 허용한다"
  if [ -n "$TOKEN" ]; then
    GOOD=$(code -H "authorization: Bearer $TOKEN" "$MES_DIRECT/$PROBE_PATH")
    [ "$GOOD" = "200" ] && ok "Keycloak 토큰 수용 200" || ng "Keycloak 토큰 수용" "실제=$GOOD"
  fi
  echo "  참고. 성공기준 2(SSO 전환 완료) 판정은 AUTH_MODE=oidc 로 재기동한 뒤 이 스크립트를 다시 실행한다."
fi

step "3. WP3 Gateway — 라우팅과 1차 게이트"
if [ "$(code "$GATEWAY/healthz")" = "200" ]; then
  ok "Gateway healthz 200"

  GW_NO_TOKEN=$(code "$GATEWAY/api/v1/mes/$PROBE_PATH")
  [ "$GW_NO_TOKEN" = "401" ] && ok "무토큰 요청 Gateway 401 (1차 게이트)" || ng "1차 게이트" "실제=$GW_NO_TOKEN"

  # 경로 정합 검증. rewrite가 /api/ 를 붙이지 않으면 MES가 404를 낸다(2026-07-21 정정 항목).
  GW_TOKEN="${TOKEN:-dummy-token-for-path-check}"
  GW_ROUTED=$(code -H "authorization: Bearer $GW_TOKEN" "$GATEWAY/api/v1/mes/$PROBE_PATH")
  if [ "$GW_ROUTED" = "404" ]; then
    ng "Gateway 경로 정합" "404. nginx rewrite가 MES base path(/api)를 붙이는지 확인한다"
  elif [ "$GW_ROUTED" = "200" ] || [ "$GW_ROUTED" = "401" ]; then
    ok "Gateway 경로 정합 (MES 도달, 응답 $GW_ROUTED)"
  else
    ng "Gateway 경로 정합" "예상 밖 응답 $GW_ROUTED"
  fi
else
  skip "Gateway 검증" "미기동 ($GATEWAY). infra/gateway compose 기동 후 재실행한다"
fi

step "4. WP3 성능 — Gateway 경유 지연 (09 성공기준 3)"
if [ "$(code "$GATEWAY/healthz")" = "200" ] && [ -n "$TOKEN" ]; then
  measure() {
    local url="$1" total=0 n=20
    for _ in $(seq 1 $n); do
      local t
      t=$(curl -s -o /dev/null -w '%{time_total}' -H "authorization: Bearer $TOKEN" "$url")
      total=$(python3 -c "print($total + $t)")
    done
    python3 -c "print(round($total / $n * 1000, 1))"
  }
  DIRECT_MS=$(measure "$MES_DIRECT/$PROBE_PATH")
  GW_MS=$(measure "$GATEWAY/api/v1/mes/$PROBE_PATH")
  DELTA=$(python3 -c "print(round($GW_MS - $DIRECT_MS, 1))")
  echo "  직접 ${DIRECT_MS}ms · Gateway ${GW_MS}ms · 증가 ${DELTA}ms (20회 평균)"
  python3 -c "import sys; sys.exit(0 if $DELTA <= 20 else 1)" \
    && ok "Gateway 지연 증가 20ms 이내" || ng "Gateway 지연" "증가 ${DELTA}ms"
else
  skip "지연 측정" "Gateway 또는 토큰 미비"
fi

printf '\n=== 결과 ===\n  PASS %s · FAIL %s · SKIP %s\n' "$PASS" "$FAIL" "$SKIP"
if [ "$FAIL" = 0 ] && [ "$SKIP" = 0 ]; then
  echo "  W2-4 게이트 종결 조건 충족"
elif [ "$FAIL" = 0 ]; then
  echo "  실패 없음. SKIP 항목의 선행 조건을 갖춘 뒤 재실행해 종결한다"
else
  echo "  실패 항목을 조치한다"
fi
exit "$FAIL"
