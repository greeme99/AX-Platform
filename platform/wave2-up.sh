#!/usr/bin/env bash
# Wave 2 사전 준비. 호스트 정본 Postgres에 MES DB·Outbox와 PP/MRP Inbox를 멱등 준비한다 (문서 17 §2, 18 §4-1).
# 정본은 호스트 5432다. 컨테이너 기동 로직은 제거했다. 접속은 모두 lib/db-env.sh를 거친다.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
MES_API="$ROOT/AX-MES/api"
PPMRP="$ROOT/AX-PP_MRP"

. "$HERE/lib/db-env.sh"
MES_DB="${MES_DB_NAME:-mes_db}"

step() { printf '\n=== %s ===\n' "$1"; }

step "0. 중복 Postgres 점검"
ax_detect_duplicate_postgres || {
  echo "중복 서버가 있다. 정리 후 재실행한다. bash env-postgres-check.sh"
  exit 1
}
echo "단일 서버 확인 ($AX_PG_HOST:$AX_PG_PORT)"

step "1. MES 데이터베이스 확인·생성"
if ! ax_psql_trim postgres 'select 1' | grep -q 1; then
  echo "정본 Postgres에 접속하지 못했다. 서버 기동과 .env.dev를 확인한다."
  exit 1
fi
HAS=$(ax_psql_trim postgres "select 1 from pg_database where datname='$MES_DB';")
if [ "$HAS" = "1" ]; then
  echo "$MES_DB 이미 존재"
else
  echo "$MES_DB 이 없어 생성한다"
  ax_psql postgres "create database \"$MES_DB\" owner \"$AX_PG_USER\";" >/dev/null
fi

step "2. 정본 마커 확인"
# 마커가 없고 AX_DB_MARK=1이면 심는다. 최초 1회다. 이후로는 정본 검사가 자동 동작한다.
if [ "${AX_DB_MARK:-0}" = "1" ]; then
  ax_mark_primary "$MES_DB"
  echo "$MES_DB 를 정본으로 표시했다"
else
  m=$(ax_psql_trim "$MES_DB" "select value from $AX_MARKER_TABLE where name='env';")
  if [ "$m" = "$AX_MARKER_VALUE" ]; then
    echo "정본 마커 확인 ($m)"
  else
    echo "정본 마커가 없다. 최초 준비면 AX_DB_MARK=1 로 재실행한다."
  fi
fi

step "3. MES 스키마 반영과 Prisma Client"
cd "$MES_API"
[ -d node_modules ] || { echo "의존성을 설치한다"; npm install; }
DATABASE_URL="$(ax_database_url "$MES_DB")" npx prisma db push --skip-generate
DATABASE_URL="$(ax_database_url "$MES_DB")" npx prisma generate

step "4. PP/MRP Inbox 반영과 Prisma Client"
cd "$PPMRP"
[ -d node_modules ] || { echo "의존성을 설치한다"; npm install; }
npx prisma db push --skip-generate
npx prisma generate

step "5. 준비 완료"
cat <<MSG
터미널 3개를 열어 순서대로 실행한다.

[터미널 A] MES api
  cd $HERE && bash wave2-mes-run.sh

[터미널 B] PP/MRP
  cd $PPMRP && npm run dev

[터미널 C] 매핑 대사와 E2E
  curl -X POST "http://localhost:3000/api/internal/mapping/reconcile?dryRun=true"
  curl -X POST "http://localhost:3000/api/internal/mapping/reconcile"
  cd $HERE && bash wave2-e2e-mes-ppmrp.sh
MSG
