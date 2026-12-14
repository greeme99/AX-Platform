#!/bin/sh
# AX-QMS 백업·검증·복구(O3, DEC-QMS-WEB-043). compose의 qms-backup job(postgres 클라이언트 이미지) 안에서 돈다.
#   backup                      qms 스키마 dump + 통제문서 볼륨 tar, SHA256SUMS
#   verify  <TS>                체크섬·dump 목차·tar 목록 확인(변경 없음)
#   restore <TS> --yes <DB이름>  복구 직전 현재 상태를 먼저 백업한 뒤 복구. API는 미리 중지한다.
# B-PC backup-qms-db.sh·restore-qms-db.sh(DEC-QMS-WEB-042)를 이식·보정.
set -eu

ROOT="${QMS_BACKUP_ROOT:-/backups}"
DOCS="${QMS_DOCUMENTS_DIR:-/data/documents}"
: "${DATABASE_URL:?DATABASE_URL is required}"
# Prisma 전용 쿼리(schema·connection_limit·pool_timeout)는 libpq가 거부하므로 뗀다. 스키마는 --schema로 지정.
PGURL="${DATABASE_URL%%\?*}"
DBNAME="${PGURL##*/}"

log() { echo "[qms-backup] $*" >&2; }  # stdout은 backup의 TS 전용
fail() { echo "[qms-backup] ERROR: $*" >&2; exit 1; }

do_backup() {
  ts="$(date -u +%Y%m%dT%H%M%SZ)"; dir="$ROOT/$ts"
  [ -e "$dir" ] && fail "$dir already exists"
  mkdir -p "$dir"
  # dump 먼저, tar 나중: tar에는 dump가 가리키는 문서가 모두 들어간다(그 사이 추가된 파일은 참조 없는 여분).
  pg_dump "$PGURL" --schema=qms --format=custom --no-owner -f "$dir/qms.dump"
  tar -C "$DOCS" -cf "$dir/documents.tar" .
  (cd "$dir" && sha256sum qms.dump documents.tar > SHA256SUMS)
  log "backup $ts ($(wc -c < "$dir/qms.dump") bytes dump, $(tar -tf "$dir/documents.tar" | grep -vc '/$') files)"
  if [ -n "${QMS_BACKUP_KEEP_DAYS:-}" ]; then
    find "$ROOT" -mindepth 1 -maxdepth 1 -type d -name '20*Z' -mtime +"$QMS_BACKUP_KEEP_DAYS" -print -exec rm -rf {} + >&2
  fi
  echo "$ts"
}

do_verify() {
  dir="$ROOT/${1:?TS required}"
  [ -f "$dir/SHA256SUMS" ] || fail "$dir/SHA256SUMS not found"
  (cd "$dir" && sha256sum -c SHA256SUMS) >&2
  pg_restore --list "$dir/qms.dump" > /dev/null
  tar -tf "$dir/documents.tar" > /dev/null
  log "verify $1: dump TOC $(pg_restore --list "$dir/qms.dump" | grep -vc '^;') entries, $(tar -tf "$dir/documents.tar" | grep -vc '/$') files"
}

do_restore() {
  ts="${1:?TS required}"
  [ "${2:-}" = "--yes" ] && [ "${3:-}" = "$DBNAME" ] || fail "restore needs: restore $ts --yes $DBNAME"
  do_verify "$ts"
  pre="$(do_backup)"; log "pre-restore snapshot $pre"
  pg_restore --clean --if-exists --no-owner --single-transaction --dbname="$PGURL" "$ROOT/$ts/qms.dump"
  # 문서는 덮어쓰기만 한다(복구 시점 이후 파일은 남김, 참조 없는 여분).
  tar -C "$DOCS" -xf "$ROOT/$ts/documents.tar"
  log "restored $ts into $DBNAME (snapshot before restore: $pre)"
}

cmd="${1:-backup}"; [ $# -gt 0 ] && shift
case "$cmd" in
  backup) do_backup ;;
  verify) do_verify "$@" ;;
  restore) do_restore "$@" ;;
  *) fail "usage: backup | verify <TS> | restore <TS> --yes <DB>" ;;
esac
