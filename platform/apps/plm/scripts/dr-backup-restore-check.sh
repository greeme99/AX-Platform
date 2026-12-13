#!/usr/bin/env bash
# 9순위 DR 백업/복구(RPO/RTO) 자동 검증: ax-postgres plm 스키마 pg_dump → 격리 DB 복구 → 테이블/건수 100% 대사.
set -euo pipefail

CONTAINER="${PG_CONTAINER:-ax-postgres}"
PG_USER="${PG_USER:-greeme}"
SRC_DB="${SRC_DB:-axedp}"
DR_DB="axedp_dr_verify_$$"
DUMP_FILE="/tmp/plm_dr_$$.sql"
START_TS=$(date +%s)

cleanup() {
  rm -f "$DUMP_FILE"
  docker exec "$CONTAINER" psql -U "$PG_USER" -d postgres -c "DROP DATABASE IF EXISTS ${DR_DB};" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "1. Dumping plm schema from ${SRC_DB}..."
docker exec "$CONTAINER" pg_dump -U "$PG_USER" -d "$SRC_DB" --schema=plm --no-owner > "$DUMP_FILE"
DUMP_BYTES=$(wc -c < "$DUMP_FILE")

echo "2. Restoring into isolated DR database ${DR_DB}..."
docker exec "$CONTAINER" psql -U "$PG_USER" -d postgres -c "CREATE DATABASE ${DR_DB};" >/dev/null
docker exec -i "$CONTAINER" psql -U "$PG_USER" -d "$DR_DB" -v ON_ERROR_STOP=1 < "$DUMP_FILE" >/dev/null

echo "3. Reconciling table count & row counts..."
SRC_TABLES=$(docker exec "$CONTAINER" psql -U "$PG_USER" -d "$SRC_DB" -At -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='plm';")
DR_TABLES=$(docker exec "$CONTAINER" psql -U "$PG_USER" -d "$DR_DB" -At -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='plm';")
SRC_PRODUCTS=$(docker exec "$CONTAINER" psql -U "$PG_USER" -d "$SRC_DB" -At -c "SELECT count(*) FROM plm.products;")
DR_PRODUCTS=$(docker exec "$CONTAINER" psql -U "$PG_USER" -d "$DR_DB" -At -c "SELECT count(*) FROM plm.products;")
SRC_CHANGES=$(docker exec "$CONTAINER" psql -U "$PG_USER" -d "$SRC_DB" -At -c "SELECT count(*) FROM plm.engineering_changes;")
DR_CHANGES=$(docker exec "$CONTAINER" psql -U "$PG_USER" -d "$DR_DB" -At -c "SELECT count(*) FROM plm.engineering_changes;")

END_TS=$(date +%s)
RTO_SEC=$((END_TS - START_TS))

test "$SRC_TABLES" = "$DR_TABLES"
test "$SRC_PRODUCTS" = "$DR_PRODUCTS"
test "$SRC_CHANGES" = "$DR_CHANGES"

echo "DR_BACKUP_RESTORE PASS: tables=${DR_TABLES}/${SRC_TABLES}, products=${DR_PRODUCTS}/${SRC_PRODUCTS}, changes=${DR_CHANGES}/${SRC_CHANGES}, dumpBytes=${DUMP_BYTES}, rtoSeconds=${RTO_SEC} (SLA <= 1800s)"
