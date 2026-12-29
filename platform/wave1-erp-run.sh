#!/usr/bin/env bash
# ERP 런타임 기동 스크립트. .env.dev의 공통 자격증명을 읽어 환경변수를 구성한다 (문서 13 부록 A·B).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ERP_DIR="$HERE/apps/erp"

. "$HERE/lib/db-env.sh"

DB_USER="${POSTGRES_USER:-greeme}"
DB_PASS="${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD}"
DB_NAME="${POSTGRES_DB:-axedp}"
WMS_URL="${WMS_BASE:-http://localhost:4016/api/v1}"

export DATABASE_URL="$(ax_database_url "$DB_NAME" erp)"
export AUTH_MODE="${AUTH_MODE:-dual}"
export PORT="${ERP_PORT:-4020}"
export EVENT_RELAY_MAP="{\"com.ax.erp.shipment-instruction.issued.v1\":\"$WMS_URL/internal/events/erp-shipment-instruction-issued\"}"

echo "ERP 기동 준비"
echo "  DB       $AX_PG_HOST:$AX_PG_PORT/$DB_NAME (schema erp)"
echo "  PORT     $PORT"
echo "  AUTH     $AUTH_MODE"
echo "  Relay    출하지시 → $WMS_URL"
echo "  중지는 Ctrl+C"
echo

cd "$ERP_DIR"
exec npm run start:dev
