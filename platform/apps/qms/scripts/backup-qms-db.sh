#!/usr/bin/env bash
# O3 백업: PostgreSQL qms 스키마를 pg_dump custom 포맷으로 백업하고 SHA-256 무결성 해시를 기록한다.
set -euo pipefail

BACKUP_DIR="${QMS_BACKUP_DIR:-$(cd "$(dirname "$0")/.." && pwd)/.backups}"
CONTAINER="${QMS_PG_CONTAINER:-ax-postgres}"
PG_USER="${PGUSER:-greeme}"
PG_DB="${PGDATABASE:-axedp}"
KEEP_DAYS="${QMS_BACKUP_KEEP_DAYS:-30}"
TS="$(date -u +%Y%m%dT%H%M%SZ)"

mkdir -p "$BACKUP_DIR"
OUT_FILE="$BACKUP_DIR/qms-${TS}.dump"

if command -v pg_dump >/dev/null 2>&1 && [ -n "${DATABASE_URL:-}" ]; then
  pg_dump "$DATABASE_URL" --schema=qms --format=custom --no-owner -f "$OUT_FILE"
elif docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$CONTAINER"; then
  docker exec "$CONTAINER" pg_dump -U "$PG_USER" -d "$PG_DB" --schema=qms --format=custom --no-owner > "$OUT_FILE"
else
  echo "[ERROR] pg_dump(DATABASE_URL) 또는 실행 중인 컨테이너($CONTAINER)를 찾을 수 없습니다." >&2
  exit 1
fi

sha256sum "$OUT_FILE" > "${OUT_FILE}.sha256"
find "$BACKUP_DIR" -type f -name "qms-*.dump*" -mtime +"$KEEP_DAYS" -delete 2>/dev/null || true

SIZE="$(wc -c < "$OUT_FILE")"
echo "[OK] QMS DB 백업 완료: $OUT_FILE (${SIZE} bytes)"
echo "[OK] SHA-256: $(cut -d' ' -f1 "${OUT_FILE}.sha256")"
