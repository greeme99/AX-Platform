#!/usr/bin/env bash
# PLM 런타임 기동 스크립트 (Wave 3 W3-2). HTTP 릴레이를 MES로 향하도록 자동 구성한다.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
PLM_APP="$HERE/apps/plm"

# DB 접속은 공용 라이브러리가 단독으로 정한다.
. "$HERE/lib/db-env.sh"

DB_USER="${POSTGRES_USER:-greeme}"
DB_PASS="${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD}"
DB_NAME="${POSTGRES_DB:-axedp}"
MES_URL="${MES_BASE:-http://localhost:4000/api}"

# PLM은 공통 DB의 plm 스키마를 쓴다. 호스트 5432가 앱이 붙는 서버다.
export DATABASE_URL="$(ax_database_url "$DB_NAME" plm)"
export AUTH_MODE="${AUTH_MODE:-dual}"
# WMS와 충돌하지 않도록 4040을 쓴다(W3-2 확정).
export PORT="${PLM_PORT:-4040}"
export OUTBOX_TRANSPORT=http
export OUTBOX_HTTP_REVISION_RELEASED_URL="$MES_URL/internal/events/plm-revision-released"

# PLM은 공통 DB의 plm 스키마를 쓴다. 정본 서버에 DB·스키마가 없으면 P1003으로 기동 실패하므로 여기서 준비한다.
step() { printf '\n=== %s ===\n' "$1"; }

step "0. 정본 DB 준비"
ax_detect_duplicate_postgres || { echo "중복 서버가 있다. bash env-postgres-check.sh"; exit 1; }
if ! ax_psql_trim postgres 'select 1' | grep -q 1; then
  echo "  정본 Postgres에 접속하지 못했다. 서버 기동과 .env.dev를 확인한다."
  exit 1
fi
HAS_DB=$(ax_psql_trim postgres "select 1 from pg_database where datname='$DB_NAME';")
if [ "$HAS_DB" = "1" ]; then
  echo "  $DB_NAME 존재"
else
  echo "  $DB_NAME 이 없어 생성한다"
  ax_psql postgres "create database \"$DB_NAME\" owner \"$AX_PG_USER\";" >/dev/null
  echo "  생성 완료"
fi
HAS_SCHEMA=$(ax_psql_trim "$DB_NAME" "select 1 from information_schema.schemata where schema_name='plm';")
if [ "$HAS_SCHEMA" != "1" ]; then
  echo "  plm 스키마가 없어 Prisma로 반영한다"
  (cd "$PLM_APP" && DATABASE_URL="$(ax_database_url "$DB_NAME" plm)" npx prisma db push --skip-generate)
else
  echo "  plm 스키마 존재"
fi

step "1. PLM 기동"
echo "PLM 기동 준비"
echo "  DB     $AX_PG_HOST:$AX_PG_PORT/$DB_NAME (schema plm)"
echo "  PORT   $PORT"
echo "  AUTH   $AUTH_MODE"
echo "  Relay  revision.released → $OUTBOX_HTTP_REVISION_RELEASED_URL"
echo "  중지는 Ctrl+C"
echo

cd "$PLM_APP"
exec npm run start:dev
