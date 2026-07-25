#!/usr/bin/env bash
# Wave 3 PLM→MES Design-to-Release E2E. 설계 Revision 확정이 현장 작업지시까지 닿는지 검증한다.
# 근거 06 ADR-005·017·020, 문서 15 Wave 3.
#
# PLM 런타임이 없어도 동작한다. PLM이 아직 HTTP 전송을 열지 못한 상태(W3-2 대기)를 고려해
# 계약 원문을 직접 전달하는 경로를 기본으로 하고, PLM이 붙으면 자동 릴레이도 함께 검증한다.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
MES_API="$ROOT/AX-MES/api"
# DB 접속은 공용 라이브러리가 단독으로 정한다. 스크립트가 경로를 직접 정하지 않는다.
. "$HERE/lib/db-env.sh"

MES="${MES_BASE:-http://localhost:4000/api}"
PLM="${PLM_BASE:-http://localhost:4040/api/v1}"
MES_DB="${MES_DB_NAME:-mes_db}"
DB_USER="${POSTGRES_USER:-greeme}"
DB_PASS="${POSTGRES_PASSWORD:-moon4606}"
PG_PORT="${MES_PG_PORT:-5432}"
RUN=$(date +%s)

PASS=0; FAIL=0; SKIP=0
ok()   { PASS=$((PASS+1)); printf '  PASS  %s\n' "$1"; }
ng()   { FAIL=$((FAIL+1)); printf '  FAIL  %s :: %s\n' "$1" "$2"; }
skip() { SKIP=$((SKIP+1)); printf '  SKIP  %s :: %s\n' "$1" "$2"; }
step() { printf '\n=== %s ===\n' "$1"; }
uuid() { python3 -c 'import uuid;print(uuid.uuid4())'; }
# JSON 키 경로를 안전하게 추출한다. eval을 쓰면 셸 인용부호가 깨진다(Wave 2 교훈).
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
# PLM은 모든 쓰기에 Idempotency-Key를 요구한다(ADR-004). 매 호출 새 키를 생성한다.
post_idem() { curl -s -X POST "$1" -H 'content-type: application/json' -H "Idempotency-Key: $(uuid)" -d "$2"; }
# 조회는 공용 라이브러리에 위임한다. 앱과 같은 서버를 보게 강제된다.
msql()     { ax_psql_trim "$MES_DB" "$1"; }
msql_raw() { ax_psql "$MES_DB" "$1"; }

step "0. 사전 조건 확인"
# 정본 DB 서버인지 먼저 확인한다. 다른 서버에 붙으면 검증 결과를 믿을 수 없다.
if ax_db_preflight $MES_DB; then
  ok "정본 DB 서버 확인 ($AX_PG_HOST:$AX_PG_PORT/$MES_DB)"
else
  ng "정본 DB 서버" "위 안내를 따른다"
  exit 1
fi

curl -sf "$MES/work-centers" >/dev/null 2>&1 \
  && ok "MES 응답 ($MES)" || { ng "MES 응답" "미기동. PORT=4000 확인"; exit 1; }

INBOX_EXISTS=$(msql "select to_regclass('public.\"MesInboxEvent\"') is not null;")
if [ "$INBOX_EXISTS" = "t" ]; then
  ok "MES Inbox 테이블 존재"
else
  # 멱등 DDL이므로 스크립트가 직접 적용한다. 수동 단계를 남기면 경로 오류로 막힌다.
  echo "  MES Inbox 테이블이 없어 DDL을 적용한다"
  DDL="$MES_API/db/migrations/002_mes_inbox.sql"
  if [ ! -f "$DDL" ]; then
    ng "MES Inbox 테이블" "DDL 파일을 찾을 수 없다. $DDL"
    exit 1
  fi
  if command -v psql >/dev/null 2>&1; then
    PGPASSWORD="$DB_PASS" psql -h 127.0.0.1 -p "$PG_PORT" -U "$DB_USER" -d "$MES_DB" -f "$DDL" >/dev/null 2>&1
  else
    docker run --rm -i -e PGPASSWORD="$DB_PASS" postgres:16-alpine \
      psql -h host.docker.internal -p "$PG_PORT" -U "$DB_USER" -d "$MES_DB" < "$DDL" >/dev/null 2>&1
  fi
  INBOX_EXISTS=$(msql "select to_regclass('public.\"MesInboxEvent\"') is not null;")
  if [ "$INBOX_EXISTS" = "t" ]; then
    ok "MES Inbox 테이블 생성 완료"
    echo "  주의. MES 런타임이 이 테이블을 인식하려면 Prisma Client 재생성이 필요할 수 있다."
    echo "        오류가 나면 터미널 A를 Ctrl+C 하고 다음을 실행한 뒤 재기동한다."
    echo "        cd $MES_API && npx prisma generate"
  else
    ng "MES Inbox 테이블" "생성 실패. DB 권한을 확인한다"
    exit 1
  fi
fi

PLM_UP=no
curl -sf "$PLM/health" >/dev/null 2>&1 && PLM_UP=yes
[ "$PLM_UP" = "yes" ] && ok "PLM 응답 ($PLM)" || skip "PLM 응답" "미기동. 계약 검증만 수행한다(W3-2 대기)"

step "1. MES 기준정보와 진행 중 작업지시 준비"
ITEM_CODE="ITEM-C3-$RUN"
WC_CODE="WC-C3-$RUN"

WC=$(post "$MES/work-centers" "{\"code\":\"$WC_CODE\",\"name\":\"C3 작업장\"}")
WC_ID=$(printf '%s' "$WC" | jget id)
[ -n "$WC_ID" ] && ok "WorkCenter 생성" || { ng "WorkCenter 생성" "$WC"; exit 1; }

ITEM=$(post "$MES/items" "{\"itemCode\":\"$ITEM_CODE\",\"name\":\"C3 완제품\",\"itemType\":\"PRODUCT\",\"unit\":\"EA\",\"revision\":\"A\",\"drawingNo\":\"DWG-A\"}")
ITEM_ID=$(printf '%s' "$ITEM" | jget id)
[ -n "$ITEM_ID" ] && ok "Item 생성 revision=A" || { ng "Item 생성" "$ITEM"; exit 1; }

ROUTING=$(post "$MES/routings" "{\"itemId\":\"$ITEM_ID\",\"version\":\"v1\",\"steps\":[{\"sequence\":10,\"operationCode\":\"OP10\",\"operationName\":\"조립\",\"workCenterId\":\"$WC_ID\"}]}")
ROUTING_ID=$(printf '%s' "$ROUTING" | jget id)
[ -n "$ROUTING_ID" ] && ok "Routing 생성" || { ng "Routing 생성" "$ROUTING"; exit 1; }

# 진행 중 작업지시 1건과 계획 상태 작업지시 1건을 만든다. 심각도 분기를 검증하기 위해서다.
START=$(date -u +%Y-%m-%dT%H:%M:%S)
END=$(date -u -v+1d +%Y-%m-%dT%H:%M:%S 2>/dev/null || date -u -d '+1 day' +%Y-%m-%dT%H:%M:%S)

WO1=$(post "$MES/work-orders" "{\"itemId\":\"$ITEM_ID\",\"routingId\":\"$ROUTING_ID\",\"plannedQty\":100,\"plannedStart\":\"$START\",\"plannedEnd\":\"$END\"}")
WO1_ID=$(printf '%s' "$WO1" | jget id)
patch "$MES/work-orders/$WO1_ID/status" '{"status":"RELEASED"}' >/dev/null
OP1=$(curl -s "$MES/operations/by-work-order/$WO1_ID" | jget 0 id)
patch "$MES/operations/$OP1/status" '{"status":"IN_PROGRESS"}' >/dev/null
patch "$MES/work-orders/$WO1_ID/status" '{"status":"IN_PROGRESS"}' >/dev/null
# 전이가 거부될 수 있으므로 실제 상태를 읽어 기대 심각도를 맞춘다. 소비자 로직의 오탐을 막는다.
WO1_STATUS=$(msql "select status from \"WorkOrder\" where id='$WO1_ID';")
[ -n "$WO1_STATUS" ] && ok "작업지시 1 상태 $WO1_STATUS" || { ng "작업지시 1" "$WO1"; exit 1; }
EXPECT_SEV1=WARNING
[ "$WO1_STATUS" = "IN_PROGRESS" ] && EXPECT_SEV1=CRITICAL

WO2=$(post "$MES/work-orders" "{\"itemId\":\"$ITEM_ID\",\"routingId\":\"$ROUTING_ID\",\"plannedQty\":50,\"plannedStart\":\"$START\",\"plannedEnd\":\"$END\"}")
WO2_ID=$(printf '%s' "$WO2" | jget id)
[ -n "$WO2_ID" ] && ok "작업지시 2 PLANNED" || { ng "작업지시 2" "$WO2"; exit 1; }

step "2. PLM Revision 확정 Event 전달"
EVT_ID=$(uuid)
NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ)
EVENT=$(python3 -c "
import json
print(json.dumps({
  'specversion':'1.0','id':'$EVT_ID','source':'/domains/plm',
  'type':'com.ax.plm.revision.released.v1','time':'$NOW','datacontenttype':'application/json',
  'data':{'productId':'$(uuid)','productCode':'$ITEM_CODE','revisionId':'$(uuid)',
          'revisionCode':'B','status':'RELEASED','effectiveFrom':'2026-08-01',
          'drawingNo':'DWG-B','companyCode':'1000'}}))")

R1=$(post "$MES/internal/events/plm-revision-released" "$EVENT")
S1=$(printf '%s' "$R1" | jget status)
case "$S1" in
  APPLIED)
    IMPACT=$(printf '%s' "$R1" | jget impactedWorkOrders)
    ok "Revision 반영 APPLIED (영향 WO ${IMPACT}건)"
    [ "$IMPACT" = "2" ] && ok "미완료 작업지시 2건 모두 통지" || ng "영향 범위" "기대 2건, 실제 ${IMPACT}건"
    ;;
  UNMAPPED)
    KEY=$(printf '%s' "$R1" | jget key)
    ng "Revision 반영" "품목 미매핑 key=$KEY"
    ;;
  *)
    ng "Revision 반영" "$R1"
    ;;
esac

step "3. MES 품목 갱신 검증"
REV=$(msql "select revision from \"Item\" where \"itemCode\"='$ITEM_CODE';")
[ "$REV" = "B" ] && ok "Item.revision A → B 갱신" || ng "revision 갱신" "실제=$REV"

DWG=$(msql "select \"drawingNo\" from \"Item\" where \"itemCode\"='$ITEM_CODE';")
[ "$DWG" = "DWG-B" ] && ok "도면번호 갱신" || ng "도면번호" "실제=$DWG"

step "4. 작업지시 설계변경 통지 검증"
ALERT_CNT=$(msql "select count(*) from \"Alert\" where \"sourceType\"='WorkOrder' and \"sourceId\" in ('$WO1_ID','$WO2_ID');")
[ "${ALERT_CNT:-0}" = "2" ] && ok "Alert 2건 생성" || ng "Alert 생성" "실제=${ALERT_CNT}건"

SEV1=$(msql "select severity from \"Alert\" where \"sourceId\"='$WO1_ID' limit 1;")
[ "$SEV1" = "$EXPECT_SEV1" ] && ok "작업지시 1($WO1_STATUS) 심각도 $EXPECT_SEV1" \
  || ng "심각도" "$WO1_STATUS 기대=$EXPECT_SEV1 실제=$SEV1"

SEV2=$(msql "select severity from \"Alert\" where \"sourceId\"='$WO2_ID' limit 1;")
[ "$SEV2" = "WARNING" ] && ok "PLANNED 작업지시는 WARNING" || ng "심각도" "PLANNED 실제=$SEV2"

MSG=$(msql "select message from \"Alert\" where \"sourceId\"='$WO1_ID' limit 1;")
printf '%s' "$MSG" | grep -q "$ITEM_CODE" && ok "통지문에 품목코드 포함" || ng "통지문" "품목코드 없음"

step "5. 멱등 재전송 검증"
R2=$(post "$MES/internal/events/plm-revision-released" "$EVENT")
S2=$(printf '%s' "$R2" | jget status)
[ "$S2" = "DUPLICATE" ] && ok "동일 Event 재전송 DUPLICATE" || ng "멱등성" "실제=$S2"

ALERT_CNT2=$(msql "select count(*) from \"Alert\" where \"sourceType\"='WorkOrder' and \"sourceId\" in ('$WO1_ID','$WO2_ID');")
[ "${ALERT_CNT2:-0}" = "2" ] && ok "재전송 후에도 Alert 2건 유지 (중복 없음)" || ng "중복 통지" "실제=${ALERT_CNT2}건"

step "6. 미매핑 처리 검증"
BOGUS=$(printf '%s' "$EVENT" | python3 -c "
import sys,json
e=json.load(sys.stdin); e['id']='$(uuid)'; e['data']['productCode']='ITEM-NOT-IN-MES'
print(json.dumps(e))")
R3=$(post "$MES/internal/events/plm-revision-released" "$BOGUS")
S3=$(printf '%s' "$R3" | jget status)
[ "$S3" = "UNMAPPED" ] && ok "미매핑 품목 UNMAPPED 종료" || ng "미매핑 처리" "실제=$S3"

step "7. 구독하지 않는 type 무시 검증"
OTHER=$(printf '%s' "$EVENT" | python3 -c "
import sys,json
e=json.load(sys.stdin); e['id']='$(uuid)'; e['type']='com.ax.plm.engineering-change.approved.v1'
print(json.dumps(e))")
R4=$(post "$MES/internal/events/plm-revision-released" "$OTHER")
S4=$(printf '%s' "$R4" | jget status)
[ "$S4" = "IGNORED" ] && ok "미구독 type IGNORED" || ng "type 필터" "실제=$S4"

step "8. PLM 릴레이 발행 검증 (W3-2)"
if [ "$PLM_UP" != "yes" ]; then
  skip "PLM 릴레이" "PLM 미기동. PORT=4040으로 기동 후 재실행한다"
else
  # PLM은 직무분리(SoD)를 강제한다. 작성자·제출자·리뷰어·승인자가 모두 달라야 릴리즈된다.
  # dual 모드는 claims를 설정하지 않아 actor가 항상 'dual-mode'로 고정되므로 UI 워크플로로는
  # 릴리즈를 완결할 수 없다(정당한 통제, 우회하지 않는다). 대신 릴레이 경로 자체를 실증한다.
  # PLM Outbox에 revision.released 봉투를 직접 심으면 릴레이가 2초 주기로 MES에 전달한다.
  ITEM2="ITEM-C3R-$RUN"
  post "$MES/items" "{\"itemCode\":\"$ITEM2\",\"name\":\"C3 릴레이 품목\",\"itemType\":\"PRODUCT\",\"unit\":\"EA\",\"revision\":\"A\",\"drawingNo\":\"DWG-A\"}" >/dev/null
  MES_ITEM2=$(msql "select id from \"Item\" where \"itemCode\"='$ITEM2';")
  [ -n "$MES_ITEM2" ] && ok "MES 대응 품목 준비 $ITEM2" || ng "MES 품목 준비" "생성 실패"

  # PLM Outbox는 정본 DB(axedp)의 plm 스키마에 있다. 완전한 CloudEvent 봉투를 payload로 넣는다.
  PLM_DB="${POSTGRES_DB:-axedp}"
  REL_EVT=$(uuid)
  ENVELOPE=$(python3 -c "
import json
print(json.dumps({
  'specversion':'1.0','id':'$REL_EVT','source':'/domains/plm',
  'type':'com.ax.plm.revision.released.v1','time':'$(date -u +%Y-%m-%dT%H:%M:%SZ)',
  'datacontenttype':'application/json',
  'data':{'productId':'$(uuid)','productCode':'$ITEM2','revisionId':'$(uuid)',
          'revisionCode':'C','status':'RELEASED','effectiveFrom':'2026-09-01',
          'drawingNo':'DWG-C','companyCode':'1000'}}))")

  INSERTED=$(ax_psql "$PLM_DB" "insert into plm.outbox (id, type, source, time, payload, attempts)
    values ('$REL_EVT', 'com.ax.plm.revision.released.v1', '/domains/plm', now(),
    \$json\$$ENVELOPE\$json\$::jsonb, 0) returning id;" | tr -d ' ')
  [ -n "$INSERTED" ] && ok "PLM Outbox에 revision.released 적재" || ng "Outbox 적재" "insert 실패"

  # 릴레이가 MES에 전달할 때까지 폴링한다. 기본 주기 2초.
  MES_REV=""
  for i in $(seq 1 15); do
    MES_REV=$(msql "select revision from \"Item\" where \"itemCode\"='$ITEM2';")
    [ "$MES_REV" = "C" ] && break
    sleep 2
  done
  if [ "$MES_REV" = "C" ]; then
    ok "PLM 릴레이 → MES 품목 개정 자동 반영 (A → C)"
    MES_DWG2=$(msql "select \"drawingNo\" from \"Item\" where \"itemCode\"='$ITEM2';")
    [ "$MES_DWG2" = "DWG-C" ] && ok "도면번호 자동 반영" || ng "도면번호 자동 반영" "실제=$MES_DWG2"
    INBOX_CNT=$(msql "select count(*) from \"MesInboxEvent\" where \"eventId\"='$REL_EVT';")
    [ "${INBOX_CNT:-0}" -ge 1 ] && ok "MES Inbox 기록 (릴레이 발행 Event)" || ng "Inbox 기록" "0건"
    PUBLISHED=$(ax_psql_trim "$PLM_DB" "select case when published_at is null then 'no' else 'yes' end from plm.outbox where id='$REL_EVT';")
    [ "$PUBLISHED" = "yes" ] && ok "PLM Outbox publishedAt 갱신 (전달 완료)" || ng "publishedAt" "미갱신"
  else
    ATT=$(ax_psql_trim "$PLM_DB" "select attempts from plm.outbox where id='$REL_EVT';")
    ng "릴레이 자동 반영" "30초 내 미반영. attempts=$ATT"
    echo "  확인. PLM 기동 시 OUTBOX_TRANSPORT=http 와"
    echo "        OUTBOX_HTTP_REVISION_RELEASED_URL=$MES/internal/events/plm-revision-released 설정 여부"
  fi
fi

printf '\n=== 결과 ===\n  PASS %s · FAIL %s · SKIP %s\n' "$PASS" "$FAIL" "$SKIP"
printf '  품목 %s · 작업지시 %s · %s · Event %s\n' "${ITEM_CODE:-}" "${WO1_ID:-}" "${WO2_ID:-}" "${EVT_ID:-}"
if [ "$FAIL" = 0 ]; then
  echo "  C3 Design-to-Release MES 수신 구간 검증 성공"
  [ "$SKIP" -gt 0 ] && echo "  PLM 자동 릴레이(W3-2) 완료 후 재실행하면 전 구간 관통 판정이 된다"
else
  echo "  실패 항목을 확인한다"
fi
exit "$FAIL"
