#!/usr/bin/env bash
# Wave 2 MES↔PP/MRP Plan-to-Produce E2E. 생산실적 발행부터 계획-실적 롤업까지 실런타임으로 검증한다.
# 근거 06 ADR-005·009·010·020·022, 문서 16 §2, 19 중간점검 §7-6.
#
# v2 (2026-07-25) — ADR-022 P-B5 무우회 판정 적용.
#   기존 Step 5는 Outbox 원문을 PP/MRP에 직접 POST해 릴레이 구간을 건너뛰었다.
#   이제 §5가 관통 판정이고 릴레이가 실제로 전달했는지만 본다(PP/MRP DB 읽기).
#   직접 POST를 쓰는 계약·멱등·미매핑 검사는 §6으로 옮기고 **구간 검증**으로 별도 집계한다.
#   구간 검증 결과는 관통률에 반영하지 않는다.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
ROOT_PP="${PPMRP_ROOT:-$ROOT/AX-PP_MRP}"
# DB 접속은 공용 라이브러리가 단독으로 정한다. 스크립트가 경로를 직접 정하지 않는다.
. "$HERE/lib/db-env.sh"

MES="${MES_BASE:-http://localhost:4000/api}"
PP="${PPMRP_BASE:-http://localhost:3000/api}"
PG_CT="${MES_PG_CONTAINER:-ax-postgres}"
MES_DB="${MES_DB_NAME:-mes_db}"
DB_USER="${POSTGRES_USER:-greeme}"
RUN=$(date +%s)

PASS=0; FAIL=0; SEG_PASS=0; SEG_FAIL=0
ok()   { PASS=$((PASS+1)); printf '  PASS  %s\n' "$1"; }
ng()   { FAIL=$((FAIL+1)); printf '  FAIL  %s :: %s\n' "$1" "$2"; }
# 구간 검증 전용 카운터. ADR-022 P-B5에 따라 관통률에 집계하지 않는다.
seg_ok() { SEG_PASS=$((SEG_PASS+1)); printf '  SEG-PASS  %s\n' "$1"; }
seg_ng() { SEG_FAIL=$((SEG_FAIL+1)); printf '  SEG-FAIL  %s :: %s\n' "$1" "$2"; }
step() { printf '\n=== %s ===\n' "$1"; }
uuid() { python3 -c 'import uuid;print(uuid.uuid4())'; }
# JSON에서 키 경로를 안전하게 추출한다. eval을 쓰면 셸 인용부호가 깨지므로 인자로 전달한다.
jget() {
  python3 -c '
import sys, json
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(1)
for k in sys.argv[1:]:
    try:
        d = d[int(k)] if k.lstrip("-").isdigit() else d[k]
    except Exception:
        sys.exit(1)
print(d)
' "$@" 2>/dev/null
}
post() { curl -s -X POST "$1" -H 'content-type: application/json' -d "$2"; }
patch(){ curl -s -X PATCH "$1" -H 'content-type: application/json' -d "$2"; }
# 조회는 공용 라이브러리에 위임한다. 앱과 같은 서버를 보게 강제된다.
msql()     { ax_psql_trim "$MES_DB" "$1"; }
msql_raw() { ax_psql "$MES_DB" "$1"; }

# PP/MRP 상태 조회. 릴레이가 실제로 전달했는지 확인하는 유일한 수단이다(읽기 전용).
# 주의. PP/MRP는 SQLite를 쓴다 — ADR-002 위반 부채다(19 §5 부수 부채). Postgres 이행 시 이 함수만 교체한다.
PP_DB="${PPMRP_DB_FILE:-$ROOT_PP/prisma/dev.db}"
ppsql() { # $1=SQL -> 단일 값
  python3 -c '
import sqlite3, sys
try:
    con = sqlite3.connect("file:" + sys.argv[1] + "?mode=ro", uri=True)
    row = con.execute(sys.argv[2]).fetchone()
    print("" if row is None or row[0] is None else row[0])
except Exception:
    sys.exit(1)
' "$PP_DB" "$1" 2>/dev/null
}


step "0. 사전 조건 확인"
# 정본 DB 서버인지 먼저 확인한다. 다른 서버에 붙으면 검증 결과를 믿을 수 없다.
if ax_db_preflight $MES_DB; then
  ok "정본 DB 서버 확인 ($AX_PG_HOST:$AX_PG_PORT/$MES_DB)"
else
  ng "정본 DB 서버" "위 안내를 따른다"
  exit 1
fi

curl -sf "$MES/../api/docs" >/dev/null 2>&1 || curl -sf "$MES/work-centers" >/dev/null 2>&1 \
  && ok "MES 응답 ($MES)" || { ng "MES 응답" "미기동. PORT=4000 확인"; exit 1; }

if curl -s -o /dev/null -w '%{http_code}' "$PP/internal/events/mes-production-result" -X POST \
     -H 'content-type: application/json' -d '{}' | grep -qE '400|500'; then
  ok "PP/MRP 수신 Endpoint 응답 ($PP)"
else
  ng "PP/MRP 응답" "미기동. Next.js dev 서버(3000) 확인"; exit 1
fi

OUTBOX_EXISTS=$(msql "select to_regclass('public.\"MesOutbox\"') is not null;")
if [ "$OUTBOX_EXISTS" = "t" ]; then
  ok "MES Outbox 테이블 존재"
else
  ng "MES Outbox 테이블" "없음. AX-MES/api/db/migrations/001_mes_outbox.sql 적용 필요"
  echo "  적용 명령. psql -h 127.0.0.1 -U $DB_USER -d $MES_DB -f AX-MES/api/db/migrations/001_mes_outbox.sql"
  exit 1
fi

step "1. MES 기준정보 준비"
WC_CODE="WC-E2E-$RUN"
WC=$(post "$MES/work-centers" "{\"code\":\"$WC_CODE\",\"name\":\"Wave2 작업장\"}")
WC_ID=$(printf '%s' "$WC" | jget id)
[ -n "$WC_ID" ] && ok "WorkCenter $WC_CODE" || { ng "WorkCenter 생성" "$WC"; exit 1; }

ITEM=$(post "$MES/items" "{\"itemCode\":\"ITEM-E2E-$RUN\",\"name\":\"Wave2 완제품\",\"itemType\":\"PRODUCT\",\"unit\":\"EA\"}")
ITEM_ID=$(printf '%s' "$ITEM" | jget id)
[ -n "$ITEM_ID" ] && ok "Item 생성" || { ng "Item 생성" "$ITEM"; exit 1; }

ROUTING=$(post "$MES/routings" "{\"itemId\":\"$ITEM_ID\",\"version\":\"v1\",\"steps\":[{\"sequence\":10,\"operationCode\":\"OP10\",\"operationName\":\"조립\",\"workCenterId\":\"$WC_ID\"}]}")
ROUTING_ID=$(printf '%s' "$ROUTING" | jget id)
[ -n "$ROUTING_ID" ] && ok "Routing·Step 생성" || { ng "Routing 생성" "$ROUTING"; exit 1; }

step "2. 작업지시 릴리즈와 공정 착수"
WO=$(post "$MES/work-orders" "{\"itemId\":\"$ITEM_ID\",\"routingId\":\"$ROUTING_ID\",\"plannedQty\":100,\"plannedStart\":\"$(date -u +%Y-%m-%dT%H:%M:%S)\",\"plannedEnd\":\"$(date -u -v+1d +%Y-%m-%dT%H:%M:%S 2>/dev/null || date -u -d '+1 day' +%Y-%m-%dT%H:%M:%S)\"}")
WO_ID=$(printf '%s' "$WO" | jget id)
[ -n "$WO_ID" ] && ok "WorkOrder 생성" || { ng "WorkOrder 생성" "$WO"; exit 1; }

patch "$MES/work-orders/$WO_ID/status" '{"status":"RELEASED"}' >/dev/null
# 실제 라우트는 /operations/by-work-order/:workOrderId 다(operation.controller.ts 16행).
OP_ID=$(curl -s "$MES/operations/by-work-order/$WO_ID" | jget 0 id)
[ -n "$OP_ID" ] && ok "Operation 자동 생성 $OP_ID" || { ng "Operation 생성" "릴리즈 후 공정 없음"; exit 1; }

patch "$MES/operations/$OP_ID/status" '{"status":"IN_PROGRESS"}' >/dev/null
ok "공정 IN_PROGRESS 전이"

step "3. 실적 보고와 Outbox 원자 적재"
RESULT=$(post "$MES/operations/$OP_ID/results" '{"goodQty":10,"defectQty":2}')
RESULT_ID=$(printf '%s' "$RESULT" | jget id)
[ -n "$RESULT_ID" ] && ok "실적 보고 양품 10 불량 2" || { ng "실적 보고" "$RESULT"; exit 1; }

EVT_ID=$(msql "select id from \"MesOutbox\" where payload->>'operationId'='$OP_ID' order by \"createdAt\" desc limit 1;")
[ -n "$EVT_ID" ] && ok "Outbox 적재 event=$EVT_ID" || { ng "Outbox 적재" "행 없음. 트랜잭션 적재 확인 필요"; exit 1; }

EVT_TYPE=$(msql "select type from \"MesOutbox\" where id='$EVT_ID';")
[ "$EVT_TYPE" = "com.ax.mes.production-result.recorded.v1" ] && ok "Event type 계약 일치" || ng "Event type" "실제=$EVT_TYPE"

WC_IN_PAYLOAD=$(msql "select payload->>'workCenterCode' from \"MesOutbox\" where id='$EVT_ID';")
[ "$WC_IN_PAYLOAD" = "$WC_CODE" ] && ok "payload workCenterCode 포함 (v0.7.0 계약)" || ng "workCenterCode" "실제=$WC_IN_PAYLOAD"

step "4. 릴레이 발행 확인"
PUBLISHED=""
for i in $(seq 1 10); do
  PUBLISHED=$(msql "select case when \"publishedAt\" is null then 'no' else 'yes' end from \"MesOutbox\" where id='$EVT_ID';")
  [ "$PUBLISHED" = "yes" ] && break
  sleep 2
done
if [ "$PUBLISHED" = "yes" ]; then
  ok "릴레이 발행 완료"
else
  ATT=$(msql "select attempts from \"MesOutbox\" where id='$EVT_ID';")
  ng "릴레이 발행" "미발행 attempts=$ATT · EVENT_RELAY_MAP 설정 확인"
fi

step "5. PP/MRP 릴레이 수신 검증 — C4 관통 판정 (ADR-022 P-B5)"
# 여기서만 관통을 판정한다. 어떤 이벤트도 직접 POST하지 않는다.
# MES 업무 API(실적 보고) → MES Outbox → 릴레이 → PP/MRP 수신 → 롤업이 한 흐름으로 이어져야 한다.
if [ ! -f "$PP_DB" ]; then
  ng "PP/MRP DB 접근" "파일 없음 $PP_DB. PPMRP_DB_FILE 로 경로를 지정한다"
else
  ok "PP/MRP DB 확인 ($PP_DB)"
  PP_INBOX=""
  for i in $(seq 1 15); do
    PP_INBOX=$(ppsql "select eventId from InboxEvent where eventId='$EVT_ID';")
    [ -n "$PP_INBOX" ] && break
    sleep 2
  done
  if [ -n "$PP_INBOX" ]; then
    ok "릴레이 전달 확인 — PP/MRP InboxEvent에 $EVT_ID 기록"
    # 주의. ProductionResult에 mesEventId 컬럼이 없어 Event↔실적행 직접 대조가 불가하다.
    # 현재는 최근 적재행으로 근사한다. 부채로 등록했다(21 대장 D-PP-01, Codex 백로그).
    PP_QTY=$(ppsql "select qty from ProductionResult order by createdAt desc, id desc limit 1;")
    PP_DEF=$(ppsql "select defectQty from ProductionResult order by createdAt desc, id desc limit 1;")
    if [ "${PP_QTY:-0}" -ge 10 ] 2>/dev/null && [ "${PP_DEF:-0}" -ge 2 ] 2>/dev/null; then
      ok "실적 롤업 반영 qty=$PP_QTY defectQty=$PP_DEF"
    else
      ng "실적 롤업" "qty=$PP_QTY defectQty=$PP_DEF (기대 10/2)"
    fi
  else
    ng "릴레이 전달" "30초 내 PP/MRP 미수신. 아래를 확인한다"
    echo "  1) MES EVENT_RELAY_MAP 에 com.ax.mes.production-result.recorded.v1 →"
    echo "     $PP/internal/events/mes-production-result 가 등록됐는지"
    echo "  2) MES Outbox publishedAt 갱신 여부 (§4)"
    echo "  3) PP/MRP ProductionLine.mesWorkCenterCode = '$WC_CODE' 매핑 (06 ADR-009)"
    echo "  ADR-022 P-B5. 여기서 직접 POST로 우회하면 관통 판정이 아니다."
  fi
fi

step "6. 소비 계약 구간 검증 (SEG — 관통에 집계하지 않는다)"
# 릴레이와 무관하게 소비 계약 자체를 검증한다. 직접 POST를 쓰므로 P-B5상 관통이 아니다.
# 실패 원인 분리 목적으로만 유지한다.
EVENT_JSON=$(msql_raw "select json_build_object('specversion','1.0','id',id,'source',source,'type',type,'time',to_char(\"time\" at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'),'datacontenttype','application/json','data',payload)::text from \"MesOutbox\" where id='$EVT_ID';")
[ -n "$EVENT_JSON" ] && seg_ok "Outbox 원문 CloudEvent 구성" || seg_ng "CloudEvent 구성" "조회 실패"

# 6-1. 멱등성. §5에서 릴레이가 이미 반영했으므로 재전송은 DUPLICATE여야 한다.
R2=$(post "$PP/internal/events/mes-production-result" "$EVENT_JSON")
S2=$(printf '%s' "$R2" | jget status)
[ "$S2" = "DUPLICATE" ] && seg_ok "동일 Event 재전송 DUPLICATE (중복 롤업 없음)" \
  || seg_ng "멱등성" "실제=$S2 (릴레이 미전달이면 APPLIED가 나온다 — §5 실패를 먼저 본다)"

# 6-2. 미매핑 처리. 재시도 폭주 없이 200으로 종료해야 한다.
BOGUS=$(printf '%s' "$EVENT_JSON" | python3 -c "
import sys,json
e=json.load(sys.stdin)
e['id']='$(uuid)'
e['data']['workCenterCode']='WC-NOT-MAPPED'
print(json.dumps(e))
")
R3=$(post "$PP/internal/events/mes-production-result" "$BOGUS")
S3=$(printf '%s' "$R3" | jget status)
RS3=$(printf '%s' "$R3" | jget reason)
[ "$S3" = "UNMAPPED" ] && [ "$RS3" = "LINE" ] && seg_ok "미매핑 건 UNMAPPED 종료 (재시도 폭주 없음)" \
  || seg_ng "미매핑 처리" "실제=$S3/$RS3"

step "7. 무우회 자가 검사 (ADR-022 P-B5)"
SELF="$HERE/$(basename "$0")"
# §5 관통 경로에 직접 POST가 없어야 한다. §6은 구간 검증이므로 허용한다.
BLOCK5=$(awk '/^step "5\./{f=1} /^step "6\./{f=0} f' "$SELF" | grep -cE 'post +"\$PP/internal/events' || true)
[ "${BLOCK5:-0}" = "0" ] && ok "관통 경로(§5)에 직접 POST 0건" || ng "무우회 검사" "§5에 직접 POST ${BLOCK5}건 잔존"

printf '\n=== 결과 ===\n'
printf '  관통 판정   PASS %s · FAIL %s\n' "$PASS" "$FAIL"
printf '  구간 검증   PASS %s · FAIL %s  (ADR-022 P-B5. 관통률 미집계)\n' "$SEG_PASS" "$SEG_FAIL"
printf '  WorkOrder %s · Operation %s · Event %s\n' "${WO_ID:-}" "${OP_ID:-}" "${EVT_ID:-}"
if [ "$FAIL" = 0 ]; then
  echo "  C4 Plan-to-Produce 무우회 관통 성공 (ADR-022 P-B5 충족)"
  echo "  다음. P-B6 제3자 재현 1회로 100% 확정한다."
else
  echo "  관통 실패. 구간 검증이 모두 PASS여도 C4는 관통이 아니다."
fi
exit "$FAIL"
