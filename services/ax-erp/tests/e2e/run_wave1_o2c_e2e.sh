#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVICES_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
COMPOSE_FILE="${SCRIPT_DIR}/docker-compose.e2e.yml"
PG_CONTAINER="${PG_CONTAINER:-ax-erp-wave1-e2e-pg}"

cleanup() {
  if [[ "${KEEP_DB:-0}" != "1" ]]; then
    docker compose -f "${COMPOSE_FILE}" down -v --remove-orphans >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

echo "[1/4] Building ax-erp-api and ax-erp-worker..."
cargo build --manifest-path "${SERVICES_DIR}/Cargo.toml" --bin ax-erp-api --bin ax-erp-worker

echo "[2/4] Starting ephemeral PostgreSQL 16..."
docker compose -f "${COMPOSE_FILE}" up -d --wait

echo "[3/4] Applying SQL migrations and checking P58 additive preservation..."
docker exec -i "${PG_CONTAINER}" psql -v ON_ERROR_STOP=1 -U erp_e2e -d axedp_e2e \
  < "${SERVICES_DIR}/migrations/0001_wave1_o2c.sql"
docker exec -i "${PG_CONTAINER}" psql -v ON_ERROR_STOP=1 -U erp_e2e -d axedp_e2e \
  < "${SERVICES_DIR}/migrations/0002_procurement_mm.sql"
docker exec -i "${PG_CONTAINER}" psql -v ON_ERROR_STOP=1 -U erp_e2e -d axedp_e2e \
  < "${SERVICES_DIR}/migrations/0003_inventory_lot.sql"
for f in "${SERVICES_DIR}"/migrations/000[4-9]_*.sql "${SERVICES_DIR}"/migrations/001[0-9]_*.sql; do
  docker exec -i "${PG_CONTAINER}" psql -v ON_ERROR_STOP=1 -U erp_e2e -d axedp_e2e < "${f}"
done
docker exec -i "${PG_CONTAINER}" psql -v ON_ERROR_STOP=1 -U erp_e2e -d axedp_e2e <<'SQL'
INSERT INTO erp.inventory (id, warehouse_code, item_id, company_code, qty_on_hand)
VALUES ('00000000-0000-4000-8000-000000000058', 'P58-SEED-WH',
        '00000000-0000-4000-8000-000000000059', 'AX01', 5);
INSERT INTO erp.lots (id, lot_no, warehouse_code, item_id, initial_qty, remaining_qty, ref_type)
VALUES ('00000000-0000-4000-8000-000000000060', 'P58-MIGRATION-LOT', 'P58-SEED-WH',
        '00000000-0000-4000-8000-000000000059', 5, 5, 'MIGRATION_TEST');
SQL

docker exec -i "${PG_CONTAINER}" psql -v ON_ERROR_STOP=1 -U erp_e2e -d axedp_e2e \
  < "${SERVICES_DIR}/migrations/0020_shipment_line_lot_reservations.sql"
P58_PRESERVED="$(docker exec -i "${PG_CONTAINER}" psql -v ON_ERROR_STOP=1 -U erp_e2e -d axedp_e2e -t -A -c \
  "SELECT (i.qty_on_hand = 5 AND l.remaining_qty = 5)::text FROM erp.inventory i CROSS JOIN erp.lots l WHERE i.warehouse_code='P58-SEED-WH' AND l.lot_no='P58-MIGRATION-LOT'")"
if [[ "${P58_PRESERVED}" != "true" ]]; then
  echo "P58 migration changed seeded inventory or LOT rows" >&2
  exit 1
fi
docker exec -i "${PG_CONTAINER}" psql -v ON_ERROR_STOP=1 -U erp_e2e -d axedp_e2e -c \
  "DELETE FROM erp.lots WHERE lot_no='P58-MIGRATION-LOT'; DELETE FROM erp.inventory WHERE warehouse_code='P58-SEED-WH';"

docker exec -i "${PG_CONTAINER}" psql -v ON_ERROR_STOP=1 -U erp_e2e -d axedp_e2e \
  < "${SERVICES_DIR}/migrations/0021_mes_shipment_outbox_evidence.sql"
P64_COLUMNS="$(docker exec -i "${PG_CONTAINER}" psql -v ON_ERROR_STOP=1 -U erp_e2e -d axedp_e2e -t -A -c \
  "SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='erp' AND ((table_name='shipment_line_lot_reservations' AND column_name='warehouse_id') OR (table_name='outbox' AND column_name IN ('mes_published_at','mes_attempts')))")"
if [[ "${P64_COLUMNS}" != "3" ]]; then
  echo "P64 additive migration fields are missing" >&2
  exit 1
fi
docker exec -i "${PG_CONTAINER}" psql -v ON_ERROR_STOP=1 -U erp_e2e -d axedp_e2e \
  < "${SERVICES_DIR}/migrations/0022_mes_shipment_line_links.sql"
P68_COLUMNS="$(docker exec -i "${PG_CONTAINER}" psql -v ON_ERROR_STOP=1 -U erp_e2e -d axedp_e2e -t -A -c \
  "SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='erp' AND ((table_name='customers' AND column_name IN ('mdm_version','customer_role_active')) OR (table_name='shipment_line_lot_reservations' AND column_name='mes_shipment_id') OR (table_name='mes_shipment_line_links' AND column_name='mes_shipment_id'))")"
if [[ "${P68_COLUMNS}" != "4" ]]; then
  echo "P68 additive MES Shipment link columns are missing" >&2
  exit 1
fi
echo "[4/4] Running Wave 1 O2C + Keycloak RS256 JWKS + MES mTLS outbox E2E suite..."
python3 "${SCRIPT_DIR}/wave1_o2c_e2e.py"
