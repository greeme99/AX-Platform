#!/usr/bin/env bash
# Wave 1 ERP 사전 준비. 호스트 정본 Postgres에 axedp·erp 스키마·DDL을 멱등 준비한다 (문서 13, 18 §4-1).
# 정본은 호스트 5432다. 접속은 모두 lib/db-env.sh를 거친다.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ERP="$HERE/apps/erp"

. "$HERE/lib/db-env.sh"
DB_NAME="${POSTGRES_DB:-axedp}"

step() { printf '\n=== %s ===\n' "$1"; }

step "0. 중복 Postgres 점검"
ax_detect_duplicate_postgres || {
  echo "중복 서버가 있다. 정리 후 재실행한다. bash env-postgres-check.sh"
  exit 1
}
echo "단일 서버 확인 ($AX_PG_HOST:$AX_PG_PORT)"

step "1. axedp 데이터베이스 확인·생성"
if ! ax_psql_trim postgres 'select 1' | grep -q 1; then
  echo "정본 Postgres에 접속하지 못했다. 서버 기동과 .env.dev를 확인한다."
  exit 1
fi
HAS=$(ax_psql_trim postgres "select 1 from pg_database where datname='$DB_NAME';")
if [ "$HAS" = "1" ]; then
  echo "$DB_NAME 이미 존재"
else
  echo "$DB_NAME 이 없어 생성한다"
  ax_psql postgres "create database \"$DB_NAME\" owner \"$AX_PG_USER\";" >/dev/null
fi

step "2. 정본 마커 확인"
if [ "${AX_DB_MARK:-0}" = "1" ]; then
  ax_mark_primary "$DB_NAME"
  echo "$DB_NAME 를 정본으로 표시했다"
else
  m=$(ax_psql_trim "$DB_NAME" "select value from $AX_MARKER_TABLE where name='env';")
  [ "$m" = "$AX_MARKER_VALUE" ] && echo "정본 마커 확인 ($m)" \
    || echo "정본 마커가 없다. 최초 준비면 AX_DB_MARK=1 로 재실행한다."
fi

step "3. ERP DDL 적용"
# DDL이 멱등하지 않으므로 파일별 대표 테이블 존재 여부로 재실행을 가드한다.
apply_ddl() {
  local file="$1" marker="$2" exists
  exists=$(ax_psql_trim "$DB_NAME" "select to_regclass('erp.$marker') is not null;")
  if [ "$exists" = "t" ]; then
    echo "--- $file 이미 적용됨, 건너뛴다"
  elif command -v psql >/dev/null 2>&1; then
    echo "--- $file 적용"
    PGPASSWORD="$AX_PG_PASS" psql -h "$AX_PG_HOST" -p "$AX_PG_PORT" -U "$AX_PG_USER" \
      -v ON_ERROR_STOP=1 -d "$DB_NAME" -f "$ERP/db/migrations/$file.sql"
  else
    echo "호스트 psql이 없어 DDL을 적용할 수 없다. psql 설치가 필요하다."
    exit 1
  fi
}
apply_ddl 001_erp_init          sales_orders
apply_ddl 002_erp_fulfillment   shipment_instructions
apply_ddl 003_erp_billing       billing_dues
apply_ddl 004_erp_ar            ar_entries

step "4. 적용 결과 검증"
ax_psql "$DB_NAME" "select table_name from information_schema.tables where table_schema='erp' order by 1;"
ax_psql_trim "$DB_NAME" "select count(*) from information_schema.tables where table_schema='erp';" \
  | xargs echo "erp 스키마 테이블 수 ="

step "5. Prisma Client 생성"
cd "$ERP"
[ -d node_modules ] || { echo "의존성을 먼저 설치한다"; (cd "$HERE" && (command -v pnpm >/dev/null && pnpm install || npm install)); }
DATABASE_URL="$(ax_database_url "$DB_NAME" erp)" npx prisma generate

step "6. 완료"
cat <<MSG
DB 준비가 끝났다. 다른 터미널에서 ERP를 기동한다.

  cd $HERE && bash wave1-erp-run.sh
MSG
