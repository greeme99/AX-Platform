#!/usr/bin/env bash
# ============================================================================
#  AX-EP Fix SSO  ·  더블클릭 실행 (macOS)
#  ERP·R&D가 "All-in-One에서 먼저 로그인하세요"(error=login_required)로 막힐 때 실행한다.
#  Keycloak의 SSO 클라이언트·역할·그룹·임시계정을 재시드하고, 실제 로그인 가능한지 검사한다.
# ============================================================================
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KC_DIR="$ROOT/AX-Platform/platform/infra/keycloak"
export KEYCLOAK_BASE="${KEYCLOAK_BASE:-http://localhost:8081}"
export AX_TEMP_USER="${AX_TEMP_USER:-greeme}"
# 임시 비밀번호는 커밋하지 않는다: 환경변수 → AX-Platform/platform/.env.dev(AX_TEMP_PASSWORD=) 순으로 읽는다.
if [ -z "${AX_TEMP_PASSWORD:-}" ] && [ -f "$ROOT/AX-Platform/platform/.env.dev" ]; then
  AX_TEMP_PASSWORD="$(sed -n 's/^AX_TEMP_PASSWORD=//p' "$ROOT/AX-Platform/platform/.env.dev" | tail -n 1 | tr -d '\r"')"
fi
if [ -z "${AX_TEMP_PASSWORD:-}" ]; then
  echo "AX_TEMP_PASSWORD가 없습니다. AX-Platform/platform/.env.dev에 AX_TEMP_PASSWORD=... 를 넣거나 환경변수로 지정하세요."
  if [ -t 0 ]; then read -r -p "엔터로 창을 닫습니다. " _; fi
  exit 1
fi
export AX_TEMP_PASSWORD
export AX_TEMP_EMAIL="${AX_TEMP_EMAIL:-greeme@ax.local}"

# 편집 등으로 실행 비트가 떨어져도 자체 복구한다(하위 스크립트를 bash로 호출하므로 실패하지 않지만,
# 사용자가 직접 실행할 때를 대비해 맞춰둔다).
chmod +x "$KC_DIR"/*.sh 2>/dev/null || true
chmod +x "$ROOT/AX-Platform"/*.command 2>/dev/null || true

ok(){ printf "\033[0;32m✔\033[0m %s\n" "$1"; }
no(){ printf "\033[0;31mx\033[0m %s\n" "$1"; }
in_(){ printf "\033[0;36m▸\033[0m %s\n" "$1"; }

echo "════════════════════════════════════════════"
echo "  AX-EP Fix SSO"
echo "════════════════════════════════════════════"

if ! curl -fsS -o /dev/null -m 2 "$KEYCLOAK_BASE/realms/master" 2>/dev/null; then
  no "Keycloak($KEYCLOAK_BASE)에 연결할 수 없다."
  in_ "Docker Desktop 실행 후: cd '$KC_DIR' && docker compose up -d"
  if [ -t 0 ]; then read -r -p "엔터로 닫기 " _; fi; exit 1
fi
ok "Keycloak 연결"

in_ "1/3 웹 SSO 클라이언트 재시드"
bash "$KC_DIR/seed-web-sso-clients.sh" >/tmp/ax-fix-clients.log 2>&1 \
  && ok "클라이언트 OK" || { no "클라이언트 시드 실패"; tail -5 /tmp/ax-fix-clients.log; }

in_ "2/3 역할·그룹·임시계정 재시드 (충돌 계정 자동 복구)"
bash "$KC_DIR/seed-portal-rbac.sh" 2>&1 | sed 's/^/    /' \
  && ok "RBAC OK" || no "RBAC 시드 실패"

in_ "3/4 앱 로컬 계정 주입 (ERP·R&D DB)"
bash "$KC_DIR/seed-temp-credentials.sh" 2>&1 | sed 's/^/    /'

in_ "4/4 백엔드 API 점검 (SSO 세션 교환에 필수)"
# ERP·R&D는 Keycloak 인증에 성공해도, 토큰을 도메인 세션으로 바꿀 API가 없으면 로그인이 끝나지 않는다.
api_check(){ # name port hint
  if curl -fsS -o /dev/null -m 2 "http://127.0.0.1:$2/" 2>/dev/null || curl -fsS -o /dev/null -m 2 "http://127.0.0.1:$2/health" 2>/dev/null; then
    ok "$1 API :$2 응답"
  else
    no "$1 API :$2 미기동 → 이 상태면 '$1 SSO 로그인에 실패'가 뜬다"
    in_ "  $3"
  fi
}
api_check ERP 8000 "cd '$ROOT/AX-ERP/prototype' && .venv/bin/python -m uvicorn app.main:app --port 8000"
api_check "R&D" 4080 "cd '$ROOT/AX-R&D' && pnpm dev:api"

in_ "로그인 셀프테스트"
if bash "$KC_DIR/check-sso-login.sh" 2>&1 | sed 's/^/    /'; then
  ok "SSO 정상"
  echo
  echo "  접속 순서:"
  echo "   1) 위 '백엔드 API 점검'이 모두 ✔ 인지 확인한다. x가 있으면 그 명령부터 실행한다."
  echo "      (API가 없으면 Keycloak 인증에 성공해도 'SSO 로그인에 실패'로 끝난다)"
  echo "   2) ERP(:5183) 또는 R&D(:3007)를 열고 'AX Platform SSO 로그인' 클릭"
  echo "      ID $AX_TEMP_USER  ·  PW $AX_TEMP_PASSWORD"
  echo "   3) 포털(:3010)에서 먼저 로그인해도 된다 — 이후 두 시스템은 무입력 진입."
  echo
  echo "  주의: 이미 열려 있던 탭은 하드 리로드(⌘⇧R). 옛 화면과 sessionStorage 가드가 남아 있다."
else
  no "셀프테스트 실패 — 위 메시지를 확인한다."
fi
echo "════════════════════════════════════════════"
if [ -t 0 ]; then echo; read -r -p "엔터로 창을 닫습니다. " _; fi
exit 0
