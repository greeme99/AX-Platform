#!/usr/bin/env bash
# 개발 DB 환경 진단·정리 도구. 정본 서버를 확정하고 중복을 제거한다.
#
# 2026-07-21에 Postgres 이중화로 같은 사고가 세 번 났다. 이 스크립트가 그 재발을 막는다.
#   - 진단만 한다.  bash env-postgres-check.sh
#   - 정본 표시까지. AX_DB_MARK=1 bash env-postgres-check.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/lib/db-env.sh"

step() { printf '\n=== %s ===\n' "$1"; }

step "1. ${AX_PG_PORT} 포트 점유 현황"
if command -v lsof >/dev/null 2>&1; then
  lsof -nP -iTCP:"$AX_PG_PORT" -sTCP:LISTEN 2>/dev/null || echo "  대기 중인 프로세스 없음"
else
  echo "  lsof 미가용"
fi

step "2. 정본 서버 (${AX_PG_HOST}:${AX_PG_PORT})"
echo "  버전. $(ax_psql postgres 'select version();' | cut -c1-70)"
echo "  데이터베이스."
ax_psql postgres "select '    ' || datname from pg_database where datistemplate=false order by 1;"

step "3. 컨테이너 ax-postgres (보조)"
if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx ax-postgres; then
  echo "  포트 매핑. $(docker ps --filter name=ax-postgres --format '{{.Ports}}')"
  echo "  데이터베이스."
  docker exec ax-postgres psql -U "$AX_PG_USER" -d postgres -tAc \
    "select '    ' || datname from pg_database where datistemplate=false order by 1;" 2>/dev/null \
    || echo "    조회 실패"
else
  echo "  가동 중이 아니다"
fi

step "4. 정본 마커 상태"
for db in "${POSTGRES_DB:-axedp}" "${MES_DB_NAME:-mes_db}"; do
  if ax_psql_trim "$db" 'select 1' | grep -q 1; then
    m=$(ax_psql_trim "$db" "select value from $AX_MARKER_TABLE where name='env';")
    if [ "$m" = "$AX_MARKER_VALUE" ]; then
      echo "  $db  정본 확인 ($m)"
    elif [ -n "$m" ]; then
      echo "  $db  마커 불일치. 기대 $AX_MARKER_VALUE, 실제 $m"
    else
      echo "  $db  마커 없음"
      if [ "${AX_DB_MARK:-0}" = "1" ]; then
        ax_mark_primary "$db" && echo "    → 정본으로 표시했다"
      fi
    fi
  else
    echo "  $db  접속 불가 또는 미존재"
  fi
done

step "5. 판정"
DUP=no
if command -v lsof >/dev/null 2>&1; then
  if [ "$(lsof -nP -iTCP:"$AX_PG_PORT" -sTCP:LISTEN 2>/dev/null | grep -ci 'com.docke' || true)" -ge 1 ] \
     && [ "$(lsof -nP -iTCP:"$AX_PG_PORT" -sTCP:LISTEN 2>/dev/null | grep -c 'postgres' || true)" -ge 1 ]; then
    DUP=yes
  fi
fi

if [ "$DUP" = "yes" ]; then
  cat <<'MSG'
  중복 감지. 같은 포트를 네이티브 Postgres와 Docker가 함께 점유하고 있다.

  구조적 조치는 이미 반영했다.
    infra/dev/docker-compose.yml 의 ports를 15432:5432 로 변경했다.
  아래로 컨테이너를 재생성하면 충돌이 사라진다.

    cd AX-Platform/platform
    docker compose -f infra/dev/docker-compose.yml down
    docker compose -f infra/dev/docker-compose.yml up -d

  이후 컨테이너는 15432, 정본은 호스트 5432다.
  컨테이너에 남은 기존 데이터가 필요하면 먼저 덤프한다.
    docker exec ax-postgres pg_dump -U greeme axedp > /tmp/axedp-container.sql
MSG
else
  echo "  중복 없음. 정본 서버 단일 상태다."
fi

cat <<MSG

  재발 방지 구조.
    1) 접속 좌표는 .env.dev의 PG_HOST·PG_PORT 한 곳에서만 정한다.
    2) 모든 스크립트는 lib/db-env.sh를 source해 같은 경로로 접속한다.
    3) 각 스크립트는 ax_db_preflight로 정본 마커를 확인한 뒤에만 진행한다.
    4) localhost 대신 127.0.0.1을 쓴다. localhost는 ::1로 갈릴 수 있다.
MSG
