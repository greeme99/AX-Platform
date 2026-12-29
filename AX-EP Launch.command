#!/usr/bin/env bash
# ============================================================================
#  AX-EP Launch  ·  더블클릭 실행 (macOS)
#  E2E 계통도 순서로 Keycloak → 시드 → 프런트 9종 + 포털을 기동하고 Chrome을 연다.
#  범위: frontends + Keycloak (백엔드 API는 선택 — 없어도 화면·SSO 카드 분기는 동작).
#  배포 전 임시 통일 계정: greeme / <AX_TEMP_PASSWORD 값, platform/.env.dev>.
# ============================================================================
set -uo pipefail

# 이 파일이 있는 위치 = 워크스페이스 루트(AX-* 형제 폴더 기준)
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLATFORM="$ROOT/AX-Platform/platform"
KC_DIR="$PLATFORM/infra/keycloak"
PORTAL_DIR="$PLATFORM/apps/all-in-one-portal"
LOG="$ROOT/.ax-portal-logs"; mkdir -p "$LOG"
PIDS="$LOG/pids.txt"; : > "$PIDS"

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
export KEYCLOAK_BASE="${KEYCLOAK_BASE:-http://localhost:8081}"

# 편집 등으로 실행 비트가 떨어져도 자체 복구한다.
chmod +x "$KC_DIR"/*.sh "$PLATFORM"/*.sh 2>/dev/null || true
chmod +x "$ROOT/AX-Platform"/*.command 2>/dev/null || true

CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
c_ok(){ printf "\033[0;32m✔\033[0m %s\n" "$1"; }
c_no(){ printf "\033[0;31mx\033[0m %s\n" "$1"; }
c_in(){ printf "\033[0;36m▸\033[0m %s\n" "$1"; }

open_chrome(){ [ -x "$CHROME" ] && "$CHROME" "$@" >/dev/null 2>&1 & }
# 포트가 열려 있으면 성공으로 본다. HTTP 상태코드는 보지 않는다 —
# API 루트가 404를 주는 경우에도 "기동 중"으로 판정해야 하기 때문이다.
port_up(){ curl -sS -o /dev/null -m 1 "http://127.0.0.1:$1/" 2>/dev/null; }

# 터미널 창이 닫혀도 서버가 죽지 않도록 nohup + disown으로 프로세스 그룹에서 분리한다.
# (이걸 하지 않으면 런처 창을 닫는 순간 SIGHUP으로 전부 종료돼 ERR_CONNECTION_REFUSED가 난다)
spawn(){ # label  dir  cmd  extra_env
  local label="$1" dir="$2" cmd="$3"
  nohup bash -c "cd '$dir' && ${cmd}" >"$LOG/$label.log" 2>&1 &
  local pid=$!
  echo "$pid" >>"$PIDS"
  disown "$pid" 2>/dev/null || true
}

# 백그라운드로 dev 서버를 띄우고 PID를 기록 (이미 포트가 열려 있으면 재사용)
start_web(){ # name  dir  port  cmd
  local name="$1" dir="$2" port="$3" cmd="$4"
  if port_up "$port"; then c_ok "$name :$port 이미 실행 중 — 재사용"; return; fi
  if [ ! -d "$dir" ]; then c_no "$name 경로 없음: $dir"; return; fi
  if [ ! -d "$dir/node_modules" ]; then
    c_in "$name 최초 의존성 설치… (수 분 소요)"
    ( cd "$dir" && { if command -v pnpm >/dev/null && [ -f pnpm-lock.yaml ]; then pnpm install; else npm install; fi; } ) >"$LOG/$name-install.log" 2>&1 \
      || { c_no "$name 의존성 설치 실패 — $LOG/$name-install.log"; return; }
  fi
  # Next.js의 stale .next 캐시는 "ChunkLoadError: Loading chunk app/layout failed"를 일으킨다.
  # 이전 실행이 비정상 종료(SIGHUP 등)되면 캐시가 깨진 채 남는다. 시작 전에 버린다.
  # 재빌드 비용을 감수하지 않으려면 AX_KEEP_NEXT_CACHE=1 로 끌 수 있다.
  if [ -d "$dir/.next" ] && [ "${AX_KEEP_NEXT_CACHE:-0}" != "1" ]; then
    rm -rf "$dir/.next" 2>/dev/null || true
  fi
  spawn "$name" "$dir" "$cmd"
  c_in "$name :$port 기동 중 (log: $LOG/$name.log)"
}

# 포트가 열릴 때까지 대기. 실패하면 로그 끝부분을 보여준다.
wait_port(){ # name port seconds
  local name="$1" port="$2" secs="${3:-30}" i
  for i in $(seq 1 "$secs"); do port_up "$port" && { c_ok "$name :$port 준비됨"; return 0; }; sleep 1; done
  c_no "$name :$port 응답 없음"
  [ -f "$LOG/$name.log" ] && tail -6 "$LOG/$name.log" | sed 's/^/      /'
  return 1
}

echo "════════════════════════════════════════════════"
echo "  AX-EP Launch  —  $(date '+%Y-%m-%d %H:%M')"
echo "════════════════════════════════════════════════"

# ── 티어 0: Keycloak + RBAC/SSO 시드 ────────────────────────────────────────
# 하드 게이트. Keycloak이 없으면 ERP·R&D는 반드시 8081로 리다이렉트된 뒤 멈춘다(연결 거부).
# 반쪽 상태로 진행하면 원인 파악만 어려워지므로 여기서 중단한다.
c_in "티어 0 · Keycloak (필수)"
if port_up 8081; then
  c_ok "Keycloak :8081 이미 실행 중"
else
  if ! command -v docker >/dev/null; then
    c_no "docker 명령을 찾을 수 없다."
    echo
    echo "  ▸ Docker Desktop을 설치·실행한 뒤 이 런처를 다시 실행한다."
    echo "    (Docker 없이 쓰려면 Keycloak을 직접 8081로 띄워야 한다)"
    if [ -t 0 ]; then echo; read -r -p "엔터로 닫기 " _; fi; exit 1
  fi
  if ! docker info >/dev/null 2>&1; then
    c_no "Docker 데몬이 실행 중이 아니다."
    echo
    echo "  ▸ Docker Desktop을 실행(고래 아이콘이 'Running')한 뒤 이 런처를 다시 실행한다."
    if [ -t 0 ]; then echo; read -r -p "엔터로 닫기 " _; fi; exit 1
  fi
  c_in "Keycloak 컨테이너 기동 중…"
  ( cd "$KC_DIR" && docker compose up -d ) >"$LOG/keycloak.log" 2>&1
  printf "    준비 대기"
  for i in $(seq 1 45); do port_up 8081 && break; printf "."; sleep 2; done; echo
  if port_up 8081; then
    c_ok "Keycloak 기동 완료"
  else
    c_no "Keycloak이 8081에서 응답하지 않는다."
    tail -12 "$LOG/keycloak.log" | sed 's/^/      /'
    echo
    echo "  ▸ 이 상태로는 ERP·R&D 로그인이 8081에서 멈춘다. 위 로그를 확인하고 다시 실행한다."
    if [ -t 0 ]; then echo; read -r -p "엔터로 닫기 " _; fi; exit 1
  fi
fi

if port_up 8081; then
  c_in "SSO 클라이언트·RBAC·임시계정 시드"
  # 사용자 계정은 seed-portal-rbac이 단독 소유한다. 여기서 AX_PORTAL_SSO_EMAIL을 넘기면
  # 두 스크립트가 같은 이메일에 서로 다른 username을 주장해 400/409로 깨진다.
  bash "$KC_DIR/seed-web-sso-clients.sh" >"$LOG/seed-clients.log" 2>&1 \
      && c_ok "웹 클라이언트 시드" || c_no "클라이언트 시드 실패 — $LOG/seed-clients.log"
  bash "$KC_DIR/seed-portal-rbac.sh" >"$LOG/seed-rbac.log" 2>&1 \
      && c_ok "RBAC·$AX_TEMP_USER 시드" || c_no "RBAC 시드 실패 — $LOG/seed-rbac.log"
  bash "$KC_DIR/seed-temp-credentials.sh" >"$LOG/seed-temp.log" 2>&1 \
      && c_ok "앱 로컬 임시계정 주입(best-effort)" || c_no "임시계정 주입 일부 실패 — $LOG/seed-temp.log"

  # 셀프테스트: 임시계정이 실제로 로그인 가능한지 확인한다. 여기서 실패하면 포털 로그인도 실패하고
  # ERP·R&D는 login_required로 막힌다 — 원인을 화면에서 바로 알 수 있게 검사한다.
  if bash "$KC_DIR/check-sso-login.sh" >"$LOG/sso-selftest.log" 2>&1; then
    c_ok "SSO 셀프테스트 통과 ($AX_TEMP_USER 로그인 가능)"
  else
    c_no "SSO 셀프테스트 실패 — $LOG/sso-selftest.log"
    sed -n '1,12p' "$LOG/sso-selftest.log" | sed 's/^/      /'
  fi
fi

# ── 티어 4: ERP·R&D 백엔드 API ──────────────────────────────────────────────
# ERP·R&D는 SSO 토큰을 도메인 세션으로 교환할 API가 있어야 로그인이 완료된다.
# API가 없으면 Keycloak 인증에 성공해도 화면은 "SSO 로그인에 실패"로 끝난다.
c_in "티어 4 · ERP·R&D API (SSO 세션 교환에 필수)"
ERP_DIR="$ROOT/AX-ERP/prototype"
if port_up 8000; then
  c_ok "ERP API :8000 이미 실행 중"
else
  # venv가 없거나 의존성이 빠져 있으면 여기서 준비한다.
  # (PyJWT를 requirements에 추가한 뒤 재설치하지 않으면 app/oidc.py의 `import jwt`에서 즉시 크래시한다)
  if [ ! -x "$ERP_DIR/.venv/bin/python" ]; then
    c_in "ERP venv 생성 중…"
    ( cd "$ERP_DIR" && python3 -m venv .venv ) >"$LOG/erp-venv.log" 2>&1 || c_no "venv 생성 실패 — $LOG/erp-venv.log"
  fi
  if [ -x "$ERP_DIR/.venv/bin/python" ]; then
    if ! "$ERP_DIR/.venv/bin/python" -c "import jwt, uvicorn, sqlalchemy, httpx" >/dev/null 2>&1; then
      c_in "ERP 의존성 설치 중… (PyJWT 등, 최초 1회 수십 초)"
      ( cd "$ERP_DIR" && ./.venv/bin/pip install -q -r requirements.txt ) >"$LOG/erp-pip.log" 2>&1 \
        || c_no "ERP 의존성 설치 실패 — $LOG/erp-pip.log"
    fi
    if "$ERP_DIR/.venv/bin/python" -c "import jwt" >/dev/null 2>&1; then
      c_ok "ERP 의존성 확인(PyJWT 포함)"
      # is_active 컬럼(0010) 등 스키마를 최신으로 맞춘다.
      ( cd "$ERP_DIR" && ./.venv/bin/python -m alembic upgrade head ) >"$LOG/erp-migrate.log" 2>&1 \
        && c_ok "ERP 마이그레이션 최신" || c_no "ERP 마이그레이션 경고 — $LOG/erp-migrate.log"
      spawn erp-api "$ERP_DIR" "OIDC_ISSUER='$KEYCLOAK_BASE/realms/ax-enterprise' OIDC_ALLOWED_AZP=ax-erp-web ./.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8000"
      c_in "ERP API :8000 기동 중 (log: $LOG/erp-api.log)"
    else
      c_no "ERP API 기동 불가 — PyJWT 설치 실패. $LOG/erp-pip.log 확인"
    fi
  fi
fi

RND_DIR="$ROOT/AX-R&D"
if port_up 4080; then
  c_ok "R&D API :4080 이미 실행 중"
elif [ ! -d "$RND_DIR/apps/api/node_modules" ] || ! command -v pnpm >/dev/null; then
  c_no "R&D API 건너뜀 — cd '$RND_DIR' && pnpm install (pnpm 필요)"
else
  # R&D는 Prisma/PostgreSQL을 쓴다. DB가 없으면 API가 뜨더라도 조회에서 실패해
  # 브라우저에는 "Failed to fetch"로만 보인다. 먼저 DB부터 확인한다.
  RND_DB_OK=0
  if nc -z 127.0.0.1 5432 >/dev/null 2>&1; then
    c_ok "PostgreSQL :5432 응답"
    RND_DB_OK=1
  else
    c_no "PostgreSQL :5432 미기동 — R&D 로그인은 여기서 막힌다"
    echo "      ▸ Postgres.app 실행 또는:  docker run -d --name ax-pg -p 5432:5432 \\"
    echo "          -e POSTGRES_USER=\$POSTGRES_USER -e POSTGRES_PASSWORD=\$POSTGRES_PASSWORD \\"
    echo "          -e POSTGRES_DB=axplatform postgres:16-alpine"
    echo "      ▸ 접속정보는 $RND_DIR/apps/api/.env 의 DATABASE_URL 과 일치해야 한다."
  fi
  if [ "$RND_DB_OK" = "1" ]; then
    ( cd "$RND_DIR" && pnpm db:generate && pnpm db:migrate ) >"$LOG/rnd-migrate.log" 2>&1 \
      && c_ok "R&D Prisma 마이그레이션" || c_no "R&D 마이그레이션 경고 — $LOG/rnd-migrate.log"
  fi
  spawn rnd-api "$RND_DIR" "OIDC_ISSUER='$KEYCLOAK_BASE/realms/ax-enterprise' OIDC_ALLOWED_AZP=ax-rnd-web pnpm dev:api"
  c_in "R&D API :4080 기동 중 (log: $LOG/rnd-api.log)"
fi

SCM_DIR="$ROOT/AX-SCM"
if port_up 4090; then
  c_ok "SCM API :4090 이미 실행 중"
elif [ -d "$SCM_DIR/apps/api/node_modules" ] && command -v pnpm >/dev/null; then
  spawn scm-api "$SCM_DIR" "pnpm dev:api"
  c_in "SCM API :4090 기동 중 (log: $LOG/scm-api.log)"
else
  c_no "SCM API 건너뜀 — cd '$SCM_DIR' && pnpm install"
fi

wait_port erp-api 8000 25 || true
wait_port rnd-api 4080 40 || true
wait_port scm-api 4090 40 || true

# API가 뜬 뒤에 앱 로컬 계정을 다시 주입한다(최초 기동 시 DB 준비가 늦을 수 있다).
if port_up 8000 || port_up 4080; then
  bash "$KC_DIR/seed-temp-credentials.sh" 2>&1 | sed 's/^/    /'
fi

# ── 티어 5: 프런트엔드 9종 ──────────────────────────────────────────────────
c_in "티어 5 · 업무 Web (포트 표에 맞춰 기동)"
# MES는 Keycloak SSO가 아니라 자체 NextAuth 게이트(src/middleware.ts)를 쓴다. 미인증이면
# /login?callbackUrl=... 로 리다이렉트된다. middleware가 지원하는 DEMO 모드로 그 게이트를 연다.
# (운영에서는 이 플래그를 쓰지 않는다 — 로컬 시연 전용)
start_web MES      "$ROOT/AX-MES/mes-portal"              3000 "NEXT_PUBLIC_DEMO_MODE=true npm run dev"
start_web PLM      "$PLATFORM/apps/plm-web"               3001 "npm run dev"
start_web WMS      "$PLATFORM/apps/wms-web"               3002 "npm run dev"
start_web CRM      "$PLATFORM/apps/crm-web"               3003 "npm run dev"
start_web QMS      "$PLATFORM/apps/qms-web"               3004 "npm run dev"
start_web PPMRP    "$ROOT/AX-PP_MRP"                      3006 "npm run dev -- -p 3006"
start_web RND      "$ROOT/AX-R&D/apps/web"                3007 "npm run dev -- -p 3007"
start_web SCM      "$ROOT/AX-SCM/apps/web"                3009 "pnpm dev"
start_web ERP      "$ROOT/AX-ERP/prototype/frontend"      5183 "npm run dev"

# ── 포털(정적) ──────────────────────────────────────────────────────────────
if port_up 3010; then c_ok "Portal :3010 이미 실행 중"; else
  if command -v python3 >/dev/null; then
    spawn portal "$PORTAL_DIR" "python3 -m http.server 3010 --bind 127.0.0.1"
    c_in "Portal :3010 기동 중"
  else
    c_no "python3 없음 — 포털을 띄울 수 없다"
  fi
fi

# ── 기동 상태 확인 ──────────────────────────────────────────────────────────
c_in "기동 상태 확인 (dev 서버는 첫 빌드에 시간이 걸린다)"
wait_port portal 3010 30 || true
for pair in "MES 3000" "PLM 3001" "WMS 3002" "CRM 3003" "QMS 3004" "PPMRP 3006" "RND 3007" "SCM 3009" "ERP 5183"; do
  set -- $pair
  wait_port "$1" "$2" 45 >/dev/null 2>&1 && c_ok "$1 :$2" || { c_no "$1 :$2 미기동 — $LOG/$1.log"; }
done

# ── Chrome 오픈 ─────────────────────────────────────────────────────────────
if port_up 3010; then
  if [ -x "$CHROME" ]; then
    open_chrome --new-window "http://localhost:3010"
    c_ok "Chrome 실행 — http://localhost:3010"
  else
    open "http://localhost:3010" 2>/dev/null
    c_no "Chrome 미발견 — 기본 브라우저로 열었다"
  fi
else
  c_no "포털(:3010)이 뜨지 않아 브라우저를 열지 않는다. $LOG/portal.log 를 확인한다."
fi

# ── SSO 최종 검증 ───────────────────────────────────────────────────────────
# ERP·R&D 로그인이 되려면 Keycloak + 각 API가 모두 살아 있어야 한다. 여기서 한 번에 판정한다.
echo
c_in "SSO 로그인 준비 상태 (ERP·R&D 접속 가능 여부)"
SSO_READY=1
port_up 8081 && c_ok "Keycloak :8081"        || { c_no "Keycloak :8081 — 필수";        SSO_READY=0; }
port_up 8000 && c_ok "ERP API :8000"          || { c_no "ERP API :8000 — ERP 로그인 불가 ($LOG/erp-api.log)"; SSO_READY=0; }
port_up 4080 && c_ok "R&D API :4080"          || { c_no "R&D API :4080 — R&D 로그인 불가 ($LOG/rnd-api.log)"; SSO_READY=0; }
port_up 5183 && c_ok "ERP Web :5183"          || c_no "ERP Web :5183"
port_up 3007 && c_ok "R&D Web :3007"          || c_no "R&D Web :3007"
if [ "$SSO_READY" = "1" ]; then
  c_ok "ERP·R&D 모두 SSO 로그인 가능 상태"
else
  echo
  echo "  ⚠ 위 x 항목 때문에 ERP 또는 R&D 로그인이 실패한다. 해당 로그를 먼저 확인한다."
  echo "    ERP  실패 원인 1순위: PyJWT 미설치 → $LOG/erp-pip.log"
  echo "    R&D  실패 원인 1순위: PostgreSQL(5432) 미기동 → $LOG/rnd-api.log"
fi

echo
echo "  로그인:  ID $AX_TEMP_USER  ·  PW $AX_TEMP_PASSWORD   (배포 전 임시 통일 계정)"
echo "  종료:    'AX-EP Stop.command' 실행"
echo "  로그:    $LOG"
echo "  참고:    위에서 x 표시된 시스템은 해당 로그를 확인한다."
echo "           서버는 이 창을 닫아도 계속 실행된다(nohup)."
echo "════════════════════════════════════════════════"
# 더블클릭 시 창이 바로 닫히지 않도록
if [ -t 0 ]; then echo; read -r -p "엔터를 누르면 이 창을 닫습니다 (서버는 계속 실행). " _; fi
exit 0
