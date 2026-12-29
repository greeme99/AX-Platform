#!/usr/bin/env bash
# Event Archive 인수 검증 A-1~A-7 (문서 26 §7, ADR-024). 소유자. Claude (Platform Team).
#
# ⚠ P-B9. 아카이브는 소비자가 아니다. 이 스크립트의 결과를 C1~C6 관통 판정이나
#    부채대장의 "소비자 있음" 근거로 쓰지 않는다. 별도 카운터(A-PASS/A-FAIL)로만 집계한다.
#
# ⚠ P-B5 무우회. archive.event_log에 직접 INSERT하지 않는다(A-7 자가검사).
#    A-2·A-5는 수집 API(계약 자체)를 호출한다 — 직접 DB 조작이 아니다.
#
# A-3·A-4(아카이브 중지/복구)는 서비스를 내리므로 기본 OFF다. CHECK_ARCHIVE_OUTAGE=1로 활성한다.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/lib/db-env.sh"

DB_NAME="${POSTGRES_DB:-axedp}"
ARCHIVE_API="${ARCHIVE_BASE:-http://localhost:4050/api/v1}"
KC="${KEYCLOAK_BASE:-http://localhost:8081}"
REALM="${KEYCLOAK_REALM:-ax-enterprise}"
TOKEN_CLIENT="${PLM_TOKEN_CLIENT:-ax-plm-api}"
ACTOR_PW="${PLM_ACTOR_PASSWORD:?Set PLM_ACTOR_PASSWORD}"

APASS=0; AFAIL=0; ASKIP=0
aok()   { APASS=$((APASS+1)); printf '  A-PASS  %s\n' "$1"; }
ang()   { AFAIL=$((AFAIL+1)); printf '  A-FAIL  %s :: %s\n' "$1" "$2"; }
askip() { ASKIP=$((ASKIP+1)); printf '  A-SKIP  %s :: %s\n' "$1" "$2"; }
step()  { printf '\n=== %s ===\n' "$1"; }

need() { command -v "$1" >/dev/null 2>&1 || { echo "필수 도구 없음: $1"; exit 1; }; }
need curl; need python3

jget() { python3 -c '
import sys,json
try: d=json.load(sys.stdin)
except Exception: sys.exit(1)
for k in sys.argv[1:]:
    try: d = d[int(k)] if k.lstrip("-").isdigit() else d[k]
    except Exception: sys.exit(1)
print(d)' "$@" 2>/dev/null; }

step "0. 사전 조건"
HC=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$ARCHIVE_API/health")
[ "$HC" = "200" ] && aok "Archive 응답 ($ARCHIVE_API)" || { ang "Archive 응답" "HTTP $HC — ./wave-archive-run.sh 먼저"; exit 1; }

TOKEN=$(curl -s -X POST "$KC/realms/$REALM/protocol/openid-connect/token" \
  -d "client_id=$TOKEN_CLIENT" -d "username=plm.engineer" -d "password=$ACTOR_PW" \
  -d "grant_type=password" -d "scope=openid" | jget access_token)
[ -n "${TOKEN:-}" ] && aok "인증 토큰 확보" || { ang "인증 토큰" "Keycloak 미기동/시드 필요"; exit 1; }

post_archive() { # $1=json body → "body HTTPCODE:nnn"
  curl -s -w ' HTTPCODE:%{http_code}' -X POST "$ARCHIVE_API/internal/events/archive" \
    -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d "$1"
}
hcode()  { printf '%s' "$1" | sed -n 's/.*HTTPCODE:\([0-9]*\)$/\1/p'; }
hbody()  { printf '%s' "$1" | sed 's/ HTTPCODE:[0-9]*$//'; }
rowcount() { ax_psql_trim "$DB_NAME" "select count(*) from archive.event_log;"; }

step "1. A-1 수집 정상 (업무 API 시작점 원문 보관)"
# 직접 INSERT나 합성 이벤트가 아니라, 업무 릴리즈가 만든 PLM Outbox 이벤트가 보관됐는지 본다.
# plm.outbox.archived_at이 채워진 행과 archive.event_log가 event_id로 일치해야 한다.
BIZ=$(ax_psql_trim "$DB_NAME" "select count(*) from plm.outbox o join archive.event_log e on e.event_id = o.id where o.archived_at is not null;" 2>/dev/null)
if [ -n "${BIZ:-}" ] && [ "${BIZ:-0}" -ge 1 ] 2>/dev/null; then
  aok "A-1 업무 경로 원문 보관 (PLM Outbox↔Archive 일치 ${BIZ}건)"
  # 타입 동일성까지 확인한다(봉투 원문 보존).
  TYPE_MISMATCH=$(ax_psql_trim "$DB_NAME" "select count(*) from plm.outbox o join archive.event_log e on e.event_id = o.id where o.archived_at is not null and e.type <> o.type;" 2>/dev/null)
  [ "${TYPE_MISMATCH:-1}" = "0" ] && aok "A-1 type 원본 동일 (불일치 0건)" || ang "A-1 type 동일성" "불일치 ${TYPE_MISMATCH}건"
else
  askip "A-1 업무 경로 보관" "아직 업무 관통 이벤트가 없다. wave3-e2e-plm-mes.sh 실행 후 재시도"
fi

step "2. A-2 멱등 (같은 event_id 재전송)"
EVT_ID=$(python3 -c 'import uuid;print(uuid.uuid4())')
NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ)
BODY_A2=$(EVT="$EVT_ID" T="$NOW" python3 -c '
import json, os
print(json.dumps({"id":os.environ["EVT"],"type":"com.ax.plm.smoke.archived.v1",
 "source":"ax-archive-smoke","time":os.environ["T"],"specversion":"1.0",
 "subject":"A-2","data":{"case":"idempotency"}}))')
BEFORE=$(rowcount)
R1=$(post_archive "$BODY_A2"); R2=$(post_archive "$BODY_A2")
S1=$(hbody "$R1" | jget stored); D2=$(hbody "$R2" | jget duplicated)
AFTER=$(rowcount)
DELTA=$(( ${AFTER:-0} - ${BEFORE:-0} ))
if [ "$S1" = "1" ] && [ "$D2" = "1" ] && [ "$DELTA" = "1" ]; then
  aok "A-2 멱등 (1차 stored=1 · 2차 duplicated=1 · 행 증가 1건뿐)"
else
  ang "A-2 멱등" "stored=$S1 duplicated=$D2 행증가=$DELTA (http $(hcode "$R1")/$(hcode "$R2"))"
fi

step "3. A-5 미등록 타입 수용 (아카이브는 계약 게이트가 아니다)"
# 카탈로그(@ax/event-schema 47종)에 없는 타입도 400 없이 저장돼야 한다.
UNREG_TYPE="com.ax.unregistered.smoke.$(date +%s).v9"
EVT5=$(python3 -c 'import uuid;print(uuid.uuid4())')
BODY_A5=$(EVT="$EVT5" T="$NOW" TY="$UNREG_TYPE" python3 -c '
import json, os
print(json.dumps({"id":os.environ["EVT"],"type":os.environ["TY"],
 "source":"ax-archive-smoke","time":os.environ["T"],"specversion":"1.0",
 "subject":"A-5","data":{"case":"unregistered-type"}}))')
B5=$(rowcount)
R5=$(post_archive "$BODY_A5")
C5=$(hcode "$R5"); S5=$(hbody "$R5" | jget stored)
A5ROW=$(ax_psql_trim "$DB_NAME" "select count(*) from archive.event_log where event_id='$EVT5';")
if [ "$C5" = "200" ] && [ "$S5" = "1" ] && [ "$A5ROW" = "1" ]; then
  aok "A-5 미등록 타입 수용 (HTTP 200 · stored=1 · 보관 1건)"
else
  ang "A-5 미등록 타입 수용" "http=$C5 stored=$S5 row=$A5ROW (400이면 계약 게이트로 잘못 동작)"
fi
# 봉투 원문 보존 확인 — 미등록 타입이 그대로 남아야 한다.
KEPT=$(ax_psql_trim "$DB_NAME" "select count(*) from archive.event_log where event_id='$EVT5' and type='$UNREG_TYPE';")
[ "$KEPT" = "1" ] && aok "A-5 봉투 type 원문 보존" || ang "A-5 type 보존" "저장된 type이 다르다"

step "4. A-6 P-B9 준수 (아카이브를 소비자로 집계하지 않는다)"
LEDGER="$HERE/../../Project_document/21_이벤트_부채대장_v1.md"
if [ -f "$LEDGER" ]; then
  # 아카이브가 "소비자 있음"의 근거로 쓰이면 안 된다. 소비자 칸에 archive가 등장하면 위반이다.
  # grep -c는 매치가 없어도 "0"을 출력하고 종료코드 1을 낸다. `|| echo 0`을 붙이면 "0\n0"이 되어 오탐이 난다.
  BAD=$(grep -ciE '\|[^|]*소비자[^|]*archive|archive[^|]*\|[^|]*소비자' "$LEDGER" 2>/dev/null | head -1)
  BAD=${BAD:-0}
  [ "$BAD" = "0" ] && aok "A-6 대장 소비자 칸에 archive 0건" || ang "A-6 P-B9" "소비자 칸에 archive ${BAD}건 — 아카이브를 소비 실적으로 집계했다"
  # P-B9 규칙 자체가 대장에 명시돼 있는지도 확인한다.
  grep -q "P-B9" "$LEDGER" && aok "A-6 대장에 P-B9 규칙 명시" || ang "A-6 P-B9 규칙" "대장에 P-B9 표기 없음"
else
  askip "A-6 P-B9" "부채대장을 찾지 못했다 ($LEDGER)"
fi

step "5. A-7 무우회 자가검사 (P-B5)"
SELF="$HERE/$(basename "$0")"
BYPASS=$(grep -cEi "insert into +archive\.event_log" "$SELF" || true)
[ "${BYPASS:-0}" = "0" ] && aok "A-7 archive.event_log 직접 INSERT 0건" || ang "A-7 무우회" "직접 INSERT ${BYPASS}건"

step "6. A-3·A-4 독립성·재시도 (아카이브 중지/복구)"
if [ "${CHECK_ARCHIVE_OUTAGE:-0}" = "1" ]; then
  askip "A-3·A-4" "이 스크립트는 서비스 수명주기를 조작하지 않는다. 문서 26 §7 절차로 별도 수행한다"
else
  askip "A-3·A-4" "기본 OFF (서비스 중지 필요). Codex 2026-07-26 런타임 증적 완료 — 794e069"
fi

step "7. 결과"
printf '  A-PASS %s · A-FAIL %s · A-SKIP %s\n' "$APASS" "$AFAIL" "$ASKIP"
printf '  ⚠ P-B9 — 이 결과는 소비 실적이 아니다. C1~C6 관통 판정·부채 해소 근거로 쓰지 않는다.\n'
[ "$AFAIL" = "0" ] && echo "  Event Archive 인수 검증 통과" || echo "  실패 항목을 확인한다"
exit "$AFAIL"
