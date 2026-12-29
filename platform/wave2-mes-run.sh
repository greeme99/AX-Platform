#!/usr/bin/env bash
# MES api 기동 스크립트. .env.dev 자격증명과 PP/MRP 릴레이 대상을 자동 구성한다 (문서 17 §3).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
MES_API="$ROOT/AX-MES/api"

. "$HERE/lib/db-env.sh"

DB_USER="${POSTGRES_USER:-greeme}"
DB_PASS="${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD}"
MES_DB="${MES_DB_NAME:-mes_db}"
PP_URL="${PPMRP_BASE:-http://localhost:3000/api}"

export DATABASE_URL="$(ax_database_url "$MES_DB")"
# AUTH_MODE 기본은 dual. W2-4 성공기준 2를 판정할 때는 AUTH_MODE=oidc 로 실행한다.
export AUTH_MODE="${AUTH_MODE:-dual}"
export PORT="${MES_PORT:-4000}"
export EVENT_RELAY_MAP="{\"com.ax.mes.production-result.recorded.v1\":\"$PP_URL/internal/events/mes-production-result\"}"

echo "MES api 기동 준비"
echo "  DB     $AX_PG_HOST:$AX_PG_PORT/$MES_DB"
echo "  PORT   $PORT"
echo "  AUTH   $AUTH_MODE"
echo "  Relay  실적 → $PP_URL/internal/events/mes-production-result"
echo "  중지는 Ctrl+C"
echo

cd "$MES_API"
exec npm run start:dev
