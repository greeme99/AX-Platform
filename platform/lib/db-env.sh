#!/usr/bin/env bash
# 개발 DB 접속의 단일 진실 공급원. 모든 wave 스크립트가 이 파일을 source한다.
#
# 왜 필요한가. 2026-07-21에 같은 사고가 세 번 났다.
#   1) Wave 2 Outbox 조회가 컨테이너를 보고 "행 없음"으로 오판
#   2) PLM이 호스트에 axedp가 없어 P1003으로 기동 실패
#   3) 검증 스크립트와 앱이 서로 다른 서버를 보고 결과가 어긋남
# 근본 원인은 Postgres가 둘인데 각 스크립트가 접속 경로를 제각각 정한 것이다.
# 이 파일이 경로를 한 곳에서 정하고, 잘못된 서버에 붙으면 즉시 실패시킨다.

# ---------- 설정 로드 ----------
_AX_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AX_PLATFORM_DIR="$(cd "$_AX_LIB_DIR/.." && pwd)"

if [ -f "$AX_PLATFORM_DIR/.env.dev" ]; then
  set -a; . "$AX_PLATFORM_DIR/.env.dev"; set +a
else
  echo "치명. $AX_PLATFORM_DIR/.env.dev 가 없다. 개발 자격증명 파일을 먼저 만든다." >&2
  return 1 2>/dev/null || exit 1
fi

# localhost는 ::1 또는 127.0.0.1로 해석돼 서버가 갈릴 수 있다. 항상 IP를 명시한다.
AX_PG_HOST="${PG_HOST:-127.0.0.1}"
AX_PG_PORT="${PG_PORT:-5432}"
AX_PG_USER="${POSTGRES_USER:-greeme}"
AX_PG_PASS="${POSTGRES_PASSWORD:?POSTGRES_PASSWORD not set — check .env.dev}"

# ---------- 접속 도우미 ----------

# 지정 DB에 SQL을 실행한다. 첫 인자가 DB명, 둘째가 SQL이다.
ax_psql() {
  local db="$1" sql="$2"
  if command -v psql >/dev/null 2>&1; then
    PGPASSWORD="$AX_PG_PASS" psql -h "$AX_PG_HOST" -p "$AX_PG_PORT" -U "$AX_PG_USER" \
      -d "$db" -tAc "$sql" 2>/dev/null
  else
    docker run --rm -e PGPASSWORD="$AX_PG_PASS" postgres:16-alpine \
      psql -h host.docker.internal -p "$AX_PG_PORT" -U "$AX_PG_USER" \
      -d "$db" -tAc "$sql" 2>/dev/null
  fi
}

# 공백 제거 버전. 단일 값 비교용이다. JSON 조회에는 ax_psql을 쓴다.
ax_psql_trim() { ax_psql "$1" "$2" | tr -d ' '; }

# 앱이 쓸 접속 문자열을 만든다. 스크립트가 URL을 직접 조립하지 않게 한다.
ax_database_url() {
  local db="$1" schema="${2:-}"
  if [ -n "$schema" ]; then
    printf 'postgresql://%s:%s@%s:%s/%s?schema=%s' \
      "$AX_PG_USER" "$AX_PG_PASS" "$AX_PG_HOST" "$AX_PG_PORT" "$db" "$schema"
  else
    printf 'postgresql://%s:%s@%s:%s/%s' \
      "$AX_PG_USER" "$AX_PG_PASS" "$AX_PG_HOST" "$AX_PG_PORT" "$db"
  fi
}

# ---------- 중복 서버 탐지 ----------

# 같은 포트에 Postgres가 둘 이상 대기 중인지 본다. 이 상태가 모든 사고의 원인이었다.
ax_detect_duplicate_postgres() {
  command -v lsof >/dev/null 2>&1 || return 0
  local n
  n=$(lsof -nP -iTCP:"$AX_PG_PORT" -sTCP:LISTEN 2>/dev/null | grep -c postgres || true)
  local dockern
  dockern=$(lsof -nP -iTCP:"$AX_PG_PORT" -sTCP:LISTEN 2>/dev/null | grep -ci 'com.docke' || true)
  if [ "${n:-0}" -ge 1 ] && [ "${dockern:-0}" -ge 1 ]; then
    cat >&2 <<MSG

경고. ${AX_PG_PORT} 포트에 Postgres가 둘 이상 대기 중이다.
  네이티브 Postgres와 Docker 컨테이너가 동시에 점유하면 접속 대상이 조용히 갈린다.
  정리하려면 다음을 실행한다.
    bash $AX_PLATFORM_DIR/env-postgres-check.sh

MSG
    return 1
  fi
  return 0
}

# ---------- 정본 서버 확인 ----------

# 정본 서버에는 마커 테이블을 둔다. 다른 서버에 붙으면 마커가 없으므로 즉시 드러난다.
AX_MARKER_TABLE='ax_env_marker'
AX_MARKER_VALUE="${AX_ENV_NAME:-ax-dev-primary}"

# 대상 DB에 마커를 심는다. 정본 서버를 처음 준비할 때 한 번 호출한다.
ax_mark_primary() {
  local db="$1"
  ax_psql "$db" "
    create table if not exists $AX_MARKER_TABLE (
      name text primary key,
      value text not null,
      marked_at timestamptz not null default now()
    );
    insert into $AX_MARKER_TABLE (name, value) values ('env', '$AX_MARKER_VALUE')
      on conflict (name) do update set value = excluded.value, marked_at = now();
  " >/dev/null
}

# 붙은 서버가 정본인지 검사한다. 아니면 실패시킨다.
# 스크립트는 DB 작업 전에 반드시 이 함수를 호출한다.
ax_assert_primary() {
  local db="$1" autofix="${2:-no}"

  if ! ax_psql_trim "$db" 'select 1' | grep -q 1; then
    cat >&2 <<MSG
치명. ${AX_PG_HOST}:${AX_PG_PORT}/${db} 에 접속하지 못했다.
  확인 순서.
    1) 서버가 떠 있는가.        lsof -nP -iTCP:${AX_PG_PORT} -sTCP:LISTEN
    2) DB가 있는가.             데이터베이스 ${db} 생성 여부
    3) 계정이 맞는가.           ${AX_PG_USER} / .env.dev 값
MSG
    return 1
  fi

  local marker
  marker=$(ax_psql_trim "$db" "select value from $AX_MARKER_TABLE where name='env';")

  if [ "$marker" = "$AX_MARKER_VALUE" ]; then
    return 0
  fi

  if [ -z "$marker" ] && [ "$autofix" = "mark" ]; then
    ax_mark_primary "$db"
    echo "  정본 마커를 ${db}에 심었다 ($AX_MARKER_VALUE)"
    return 0
  fi

  cat >&2 <<MSG

치명. ${AX_PG_HOST}:${AX_PG_PORT}/${db} 가 정본 서버가 아니다.
  기대 마커 '$AX_MARKER_VALUE', 실제 '${marker:-없음}'.
  다른 Postgres에 붙었을 가능성이 높다. 이 상태로 진행하면 검증 결과를 믿을 수 없다.

  조치.
    bash $AX_PLATFORM_DIR/env-postgres-check.sh   중복 서버 진단과 정리 방법
    AX_DB_MARK=1 로 실행하면 현재 서버를 정본으로 표시한다(처음 준비 시에만).

MSG
  return 1
}

# 스크립트 공통 프리플라이트. DB 작업 전에 한 줄로 호출한다.
# 사용. ax_db_preflight mes_db
ax_db_preflight() {
  local db="$1"
  ax_detect_duplicate_postgres || true
  local mode=no
  [ "${AX_DB_MARK:-0}" = "1" ] && mode=mark
  ax_assert_primary "$db" "$mode"
}
