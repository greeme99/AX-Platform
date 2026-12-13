#!/usr/bin/env bash
# O3 복구: SHA-256 검증 후 pg_restore로 qms 스키마 백업을 복구(또는 --verify-only 리허설)한다.
set -euo pipefail

DUMP_FILE="${1:-}"
MODE="${2:---restore}"
CONTAINER="${QMS_PG_CONTAINER:-ax-postgres}"
PG_USER="${PGUSER:-greeme}"
PG_DB="${PGDATABASE:-axedp}"

if [ -z "$DUMP_FILE" ] || [ ! -f "$DUMP_FILE" ]; then
  echo "Usage: $0 <path/to/qms-*.dump> [--verify-only|--restore]" >&2
  exit 1
fi

if [ -f "${DUMP_FILE}.sha256" ]; then
  sha256sum -c "${DUMP_FILE}.sha256"
else
  echo "[WARN] ${DUMP_FILE}.sha256 없음 — 체크섬 검증 생략" >&2
fi

if [ "$MODE" = "--verify-only" ]; then
  if command -v pg_restore >/dev/null 2>&1; then
    COUNT="$(pg_restore --list "$DUMP_FILE" | wc -l)"
  else
    COUNT="$(docker exec -i "$CONTAINER" pg_restore --list < "$DUMP_FILE" | wc -l)"
  fi
  echo "[OK] 백업 아카이브 무결성 확인 완료 (TOC 항목 ${COUNT}건)"
  exit 0
fi

if command -v pg_restore >/dev/null 2>&1 && [ -n "${DATABASE_URL:-}" ]; then
  pg_restore --clean --if-exists --no-owner --dbname="$DATABASE_URL" "$DUMP_FILE"
elif docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$CONTAINER"; then
  docker exec -i "$CONTAINER" pg_restore -U "$PG_USER" -d "$PG_DB" --clean --if-exists --no-owner < "$DUMP_FILE"
else
  echo "[ERROR] pg_restore(DATABASE_URL) 또는 실행 중인 컨테이너($CONTAINER)를 찾을 수 없습니다." >&2
  exit 1
fi

echo "[OK] QMS DB 복구 완료: $DUMP_FILE"
