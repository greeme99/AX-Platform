#!/usr/bin/env bash
# MDM 런타임 기동 스크립트 (R-2 선행조건). 정본 DB의 mdm 스키마에 마이그레이션을 적용하고 MDM을 4010에 띄운다.
# 근거 ADR-023(위임 엔드포인트), 문서 23·24 R-2. wave3-plm-run.sh와 같은 패턴.
#
# MDM은 원시 SQL 마이그레이션(db/migrations/*.sql)을 쓴다. 위임(003)이 mdm.items에 컬럼을 추가하므로
# Prisma Client를 재생성해야 런타임이 새 컬럼(sourceSystem 등)을 인식한다.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
MDM_APP="$HERE/apps/mdm"

# DB 접속은 공용 라이브러리가 단독으로 정한다. 경로를 직접 정하지 않는다.
. "$HERE/lib/db-env.sh"

DB_NAME="${POSTGRES_DB:-axedp}"
export DATABASE_URL="$(ax_database_url "$DB_NAME" mdm)"
export AUTH_MODE="${AUTH_MODE:-oidc}"
export PORT="${MDM_PORT:-4010}"
# MDM 인증 가드는 oidc 모드에서 AX_OIDC_ISSUER로 토큰을 검증한다(PLM 릴레이가 토큰을 보낸다).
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
  echo "  생성 완료"
fi

step "1. mdm 마이그레이션 적용 (원장 기반 1회성)"
# 원시 SQL 마이그레이션(001/002/003)은 IF NOT EXISTS가 아니어서 재적용 시 실패한다.
# mdm.schema_migrations 원장으로 적용 여부를 추적해 각 파일을 최대 1회만 적용한다(부팅 멱등).
psql_run() { # stdin=SQL, ON_ERROR_STOP
  if command -v psql >/dev/null 2>&1; then
    PGPASSWORD="$AX_PG_PASS" psql -h "$AX_PG_HOST" -p "$AX_PG_PORT" -U "$AX_PG_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -tA
  else
    PGPASSWORD="$AX_PG_PASS" docker run --rm -i -e PGPASSWORD="$AX_PG_PASS" postgres:16-alpine \
      psql -h host.docker.internal -p "$AX_PG_PORT" -U "$AX_PG_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -tA
  fi
}
apply_sql_file() { # $1=파일
  local f="$1"
  [ -f "$f" ] || { echo "  마이그레이션 파일 없음: $f"; exit 1; }
  if command -v psql >/dev/null 2>&1; then
    PGPASSWORD="$AX_PG_PASS" psql -h "$AX_PG_HOST" -p "$AX_PG_PORT" -U "$AX_PG_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -f "$f"
  else
    PGPASSWORD="$AX_PG_PASS" docker run --rm -i -e PGPASSWORD="$AX_PG_PASS" postgres:16-alpine \
      psql -h host.docker.internal -p "$AX_PG_PORT" -U "$AX_PG_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 < "$f"
  fi
}
# 원장 준비(스키마는 001이 만들지만, 원장은 그보다 먼저 존재해야 하므로 public에 둔다).
echo "create table if not exists public.mdm_schema_migrations (filename text primary key, applied_at timestamptz not null default now());" | psql_run >/dev/null
for m in 001_mdm_init.sql 002_mdm_outbox.sql 003_mdm_plm_delegation.sql; do
  f="$MDM_APP/db/migrations/$m"
  [ -f "$f" ] || continue
  done_flag=$(printf "select 1 from public.mdm_schema_migrations where filename='%s';" "$m" | psql_run)
  if [ "$done_flag" = "1" ]; then
    echo "  건너뜀 $m (원장 기적용)"
    continue
  fi
  echo "  적용 $m"
  apply_sql_file "$f" >/dev/null
  printf "insert into public.mdm_schema_migrations(filename) values('%s') on conflict do nothing;" "$m" | psql_run >/dev/null
done
# 위임 산출물 확인
HAS_SRC=$(ax_psql_trim "$DB_NAME" "select count(*) from information_schema.columns where table_schema='mdm' and table_name='items' and column_name='source_ref_id';")
[ "$HAS_SRC" = "1" ] && echo "  ✔ mdm.items.source_ref_id 존재 (003 적용됨)" || { echo "  ✘ source_ref_id 없음 — 003 적용 실패"; exit 1; }
HAS_IDEM=$(ax_psql_trim "$DB_NAME" "select to_regclass('mdm.idempotency_record') is not null;")
[ "$HAS_IDEM" = "t" ] && echo "  ✔ mdm.idempotency_record 존재" || { echo "  ✘ idempotency_record 없음"; exit 1; }

step "2. Prisma Client 재생성 (위임 신규 컬럼 인식)"
(cd "$MDM_APP" && DATABASE_URL="$DATABASE_URL" npx prisma generate >/dev/null)
echo "  ✔ prisma generate 완료"

step "3. MDM 기동"
echo "  DB     $AX_PG_HOST:$AX_PG_PORT/$DB_NAME (schema mdm)"
echo "  PORT   $PORT"
echo "  AUTH   $AUTH_MODE (issuer $AX_OIDC_ISSUER)"
echo "  위임   POST /api/v1/internal/plm/item-projection"
echo "  Health GET  /api/v1/health   (준비성: /api/v1/health/ready)"
echo "  중지는 Ctrl+C"
echo
cd "$MDM_APP"
exec npm run start:dev
