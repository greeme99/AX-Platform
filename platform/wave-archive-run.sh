#!/usr/bin/env bash
# Event Archive 기동 스크립트 (R-6 선행조건). archive 스키마를 적용하고 Archive를 4050에 띄운다.
# 근거 ADR-024(P-B9), 문서 26 §3·§8. wave-mdm-run.sh와 동일 패턴(원장 기반 1회성 마이그레이션).
#
# ⚠ P-B9. 아카이브는 소비자가 아니다. 여기서 적재된 이벤트는 업무 상태를 만들지 않으며
#    부채대장의 "소비자 있음" 판정 근거로 쓰지 않는다.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ARCHIVE_APP="$HERE/apps/archive"

. "$HERE/lib/db-env.sh"

DB_NAME="${POSTGRES_DB:-axedp}"
export DATABASE_URL="$(ax_database_url "$DB_NAME" archive)"
export AUTH_MODE="${AUTH_MODE:-oidc}"
export PORT="${ARCHIVE_PORT:-4050}"
export AX_OIDC_ISSUER="${AX_OIDC_ISSUER:-${OIDC_ISSUER:-http://localhost:8081/realms/ax-enterprise}}"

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
fi

step "1. archive 마이그레이션 적용 (원장 기반 1회성)"
psql_run() {
  if command -v psql >/dev/null 2>&1; then
    PGPASSWORD="$AX_PG_PASS" psql -h "$AX_PG_HOST" -p "$AX_PG_PORT" -U "$AX_PG_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -tA
  else
    PGPASSWORD="$AX_PG_PASS" docker run --rm -i -e PGPASSWORD="$AX_PG_PASS" postgres:16-alpine \
      psql -h host.docker.internal -p "$AX_PG_PORT" -U "$AX_PG_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -tA
  fi
}
apply_sql_file() {
  local f="$1"
  [ -f "$f" ] || { echo "  마이그레이션 파일 없음: $f"; exit 1; }
  if command -v psql >/dev/null 2>&1; then
    PGPASSWORD="$AX_PG_PASS" psql -h "$AX_PG_HOST" -p "$AX_PG_PORT" -U "$AX_PG_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -f "$f"
  else
    PGPASSWORD="$AX_PG_PASS" docker run --rm -i -e PGPASSWORD="$AX_PG_PASS" postgres:16-alpine \
      psql -h host.docker.internal -p "$AX_PG_PORT" -U "$AX_PG_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 < "$f"
  fi
}
echo "create table if not exists public.archive_schema_migrations (filename text primary key, applied_at timestamptz not null default now());" | psql_run >/dev/null
for m in 001_archive_init.sql; do
  f="$ARCHIVE_APP/db/migrations/$m"
  [ -f "$f" ] || continue
  done_flag=$(printf "select 1 from public.archive_schema_migrations where filename='%s';" "$m" | psql_run)
  if [ "$done_flag" = "1" ]; then
    echo "  건너뜀 $m (원장 기적용)"
    continue
  fi
  echo "  적용 $m"
  apply_sql_file "$f" >/dev/null
  printf "insert into public.archive_schema_migrations(filename) values('%s') on conflict do nothing;" "$m" | psql_run >/dev/null
done
HAS_TBL=$(ax_psql_trim "$DB_NAME" "select to_regclass('archive.event_log') is not null;")
[ "$HAS_TBL" = "t" ] && echo "  ✔ archive.event_log 존재" || { echo "  ✘ archive.event_log 없음 — 001 적용 실패"; exit 1; }

step "2. 의존성·Prisma Client"
if [ ! -d "$ARCHIVE_APP/node_modules" ]; then
  echo "  node_modules 없음 — 워크스페이스 설치를 먼저 수행한다"
  (cd "$HERE" && (pnpm install || npm install))
fi
(cd "$ARCHIVE_APP" && DATABASE_URL="$DATABASE_URL" npx prisma generate >/dev/null)
echo "  ✔ prisma generate 완료"

step "3. Archive 기동"
echo "  DB     $AX_PG_HOST:$AX_PG_PORT/$DB_NAME (schema archive)"
echo "  PORT   $PORT"
echo "  AUTH   $AUTH_MODE (issuer $AX_OIDC_ISSUER)"
echo "  수집   POST /api/v1/events"
echo "  Health GET  /api/v1/health   (준비성: /api/v1/health/ready)"
echo "  ⚠ P-B9  아카이브는 소비자가 아니다. 업무 상태를 만들지 않는다."
echo "  중지는 Ctrl+C"
echo
cd "$ARCHIVE_APP"
exec npm run start:dev
