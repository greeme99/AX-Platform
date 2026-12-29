#!/usr/bin/env bash
# Wave 3 PLM→MES Design-to-Release E2E. 설계 Revision 확정이 현장 작업지시까지 닿는지 검증한다.
# 근거 06 ADR-005·017·020·022, 문서 15 Wave 3, 문서 18 §1-2.
#
# v2 (2026-07-25) — ADR-022 P-B5 무우회 판정 적용. W3-3 Codex 시정 요청 5건 전건 반영.
#   1) PLM 쓰기 호출마다 서로 다른 Idempotency-Key를 보낸다.
#   2) Step 8은 PLM_ENGINEER_TOKEN·PLM_REVIEWER_TOKEN·PLM_APPROVER_TOKEN 3개 OIDC 토큰을 받는다.
#   3) 제품·Revision 생성과 submit=Engineer, review=Reviewer, release=Approver로 호출한다.
#   4) 토큰이 없으면 SKIP이 아니라 사전조건 실패(exit 2)로 종료한다. 완료 기준이 SKIP 0이기 때문이다.
#   5) dual-mode actor 우회와 plm.outbox 직접 INSERT를 제거했다. 릴레이는 업무 릴리즈가 트리거한다.
#
# Step 1~7은 MES 수신 구간 검증(구간 검증)이고, Step 8만이 C3 관통 판정 근거다.
# 토큰 준비는 infra/keycloak/seed-plm-actors.sh 를 먼저 실행한다.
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
DB_PASS="${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD}"
PG_PORT="${MES_PG_PORT:-5432}"
RUN=$(date +%s)

PASS=0; FAIL=0; SKIP=0
# 위임(D-PLM-01) 전용 카운터. C3 관통 판정(PASS/FAIL/SKIP)과 분리한다 — 문서 23 §5.
DPASS=0; DFAIL=0

# ── 실패 이력 영속화 (D-TEST-02) ────────────────────────────────────────────
# 콜드스타트 간헐 실패가 재실행하면 사라져 항목을 특정하지 못했다. 실패를 **파일로 남긴다**.
# /tmp는 재부팅 시 비워지므로 저장소 하위(.wave-runs, gitignore)에 쌓는다.
RUNDIR="${WAVE3_RUN_DIR:-$HERE/.wave-runs}"
mkdir -p "$RUNDIR" 2>/dev/null
RUNLOG="$RUNDIR/history.log"
RUN_TS=$(date -u +%Y-%m-%dT%H:%M:%SZ)
logf() { printf '%s\n' "$*" >> "$RUNLOG" 2>/dev/null || true; }

# 서비스가 방금 떴는지 기록한다 — D-TEST-02 가설(신규 기동 직후 첫 실행만 실패) 검증용.
svc_uptime() { # $1=포트 $2=이름
  local pid age
  pid=$(lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | head -1)
  if [ -z "$pid" ]; then printf '%s=down ' "$2"; return; fi
  age=$(ps -o etime= -p "$pid" 2>/dev/null | tr -d ' ')
  printf '%s=%s ' "$2" "${age:-?}"
}
UPTIMES=$(svc_uptime 4000 MES; svc_uptime 4010 MDM; svc_uptime 4040 PLM; svc_uptime 4050 ARCHIVE)
logf "════ RUN $RUN  $RUN_TS  (uptime: ${UPTIMES})"

dok() { DPASS=$((DPASS+1)); printf '  D-PASS  %s\n' "$1"; }
dng() { DFAIL=$((DFAIL+1)); printf '  D-FAIL  %s :: %s\n' "$1" "$2"; logf "  D-FAIL  $1 :: $2"; }
ok()   { PASS=$((PASS+1)); printf '  PASS  %s\n' "$1"; }
ng()   { FAIL=$((FAIL+1)); printf '  FAIL  %s :: %s\n' "$1" "$2"; logf "  FAIL  $1 :: $2"; }
skip() { SKIP=$((SKIP+1)); printf '  SKIP  %s :: %s\n' "$1" "$2"; logf "  SKIP  $1 :: $2"; }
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

# --- PLM 업무 API 호출 (ADR-022 P-B5. 우회 경로를 두지 않는다) ---
# PLM은 모든 쓰기에 Idempotency-Key를 요구하고(ADR-004), 직무분리를 강제한다(ADR-017).
# 따라서 호출자는 매번 새 키와 자기 역할 토큰을 함께 보낸다.
plm_post() { # $1=token $2=url $3=body
  curl -s -X POST "$2" -H 'content-type: application/json' \
    -H "Authorization: Bearer $1" -H "Idempotency-Key: $(uuid)" -d "$3"
}
plm_post_code() { # 상태코드만 필요할 때
  curl -s -o /dev/null -w '%{http_code}' -X POST "$2" -H 'content-type: application/json' \
    -H "Authorization: Bearer $1" -H "Idempotency-Key: $(uuid)" -d "$3"
}
plm_patch() { # $1=token $2=url $3=body
  curl -s -X PATCH "$2" -H 'content-type: application/json' \
    -H "Authorization: Bearer $1" -H "Idempotency-Key: $(uuid)" -d "$3"
}

# Keycloak Direct Access Grant로 actor 토큰을 발급한다. 토큰을 환경변수로 직접 준 경우 그대로 쓴다.
KC_BASE="${KEYCLOAK_BASE:-http://localhost:8081}"
KC_REALM="${KEYCLOAK_REALM:-ax-enterprise}"
KC_CLIENT="${PLM_TOKEN_CLIENT:-ax-plm-api}"
KC_PW="${PLM_ACTOR_PASSWORD:?Set PLM_ACTOR_PASSWORD}"
issue_token() { # $1=username
  curl -s -X POST "$KC_BASE/realms/$KC_REALM/protocol/openid-connect/token" \
    -d "client_id=$KC_CLIENT" -d "username=$1" -d "password=$KC_PW" \
    -d "grant_type=password" -d "scope=openid" | jget access_token
}
token_sub() { # stdin: JWT → sub 클레임
  python3 -c '
import sys,json,base64
t=sys.stdin.read().strip()
if not t: sys.exit(1)
p=t.split(".")[1]; p+="="*(-len(p)%4)
print(json.loads(base64.urlsafe_b64decode(p)).get("sub",""))' 2>/dev/null
}

# P-B5·P-B6. 토큰이 없으면 SKIP이 아니라 사전조건 실패로 끝낸다(Codex 시정 요청 4).
require_plm_tokens() {
  PLM_ENGINEER_TOKEN="${PLM_ENGINEER_TOKEN:-$(issue_token plm.engineer)}"
  PLM_REVIEWER_TOKEN="${PLM_REVIEWER_TOKEN:-$(issue_token plm.reviewer)}"
  PLM_APPROVER_TOKEN="${PLM_APPROVER_TOKEN:-$(issue_token plm.approver)}"
  local MISSING=""
  [ -z "${PLM_ENGINEER_TOKEN:-}" ] && MISSING="$MISSING PLM_ENGINEER_TOKEN"
  [ -z "${PLM_REVIEWER_TOKEN:-}" ] && MISSING="$MISSING PLM_REVIEWER_TOKEN"
  [ -z "${PLM_APPROVER_TOKEN:-}" ] && MISSING="$MISSING PLM_APPROVER_TOKEN"
  if [ -n "$MISSING" ]; then
    printf '\n  사전조건 실패. 다음 토큰을 발급하지 못했다:%s\n' "$MISSING"
    printf '  조치. Keycloak을 기동하고 4-actor를 시드한 뒤 재실행한다.\n'
    printf '        docker compose -f infra/keycloak/docker-compose.yml up -d\n'
    printf '        ./infra/keycloak/seed-plm-actors.sh\n'
    printf '  ADR-022 P-B6. 토큰 부재는 SKIP이 아니라 사전조건 실패다.\n\n'
    exit 2
  fi
  # 세 actor가 실제로 서로 달라야 SoD가 성립한다(ADR-017).
  local E R A
  E=$(printf '%s' "$PLM_ENGINEER_TOKEN" | token_sub)
  R=$(printf '%s' "$PLM_REVIEWER_TOKEN" | token_sub)
  A=$(printf '%s' "$PLM_APPROVER_TOKEN" | token_sub)
  if [ -z "$E" ] || [ "$E" = "$R" ] || [ "$E" = "$A" ] || [ "$R" = "$A" ]; then
    printf '\n  사전조건 실패. 세 토큰의 sub가 서로 달라야 한다. engineer=%s reviewer=%s approver=%s\n\n' "$E" "$R" "$A"
    exit 2
  fi
  ok "4-actor 토큰 확보 — engineer/reviewer/approver sub 상이 확인"
}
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

step "8. PLM 업무 워크플로 무우회 관통 (W3-4 · C3 관통 판정 근거)"
# ADR-022 P-B5. 여기서만 관통을 판정한다. Step 1~7은 MES 수신 구간 검증이다.
# 경로. PLM 제품 생성 → Revision 생성 → submit(Engineer) → review(Reviewer) → release(Approver)
#       → PLM Outbox 릴레이 자동 발행 → MES 수신 → 품목 개정 반영
# 어느 단계도 DB에 직접 쓰지 않는다.
if [ "$PLM_UP" != "yes" ]; then
  printf '\n  사전조건 실패. PLM이 기동되어 있지 않다 (%s).\n' "$PLM"
  printf '  조치. AUTH_MODE=oidc OIDC_ISSUER=%s/realms/%s ./wave3-plm-run.sh\n' "$KC_BASE" "$KC_REALM"
  printf '  ADR-022 P-B6. PLM 미기동은 SKIP이 아니라 사전조건 실패다.\n\n'
  exit 2
fi
require_plm_tokens

ITEM2="ITEM-C3R-$RUN"
# MES에 대응 품목을 먼저 만든다. PLM productCode와 MES itemCode가 매핑 키다.
post "$MES/items" "{\"itemCode\":\"$ITEM2\",\"name\":\"C3 릴레이 품목\",\"itemType\":\"PRODUCT\",\"unit\":\"EA\",\"revision\":\"A\",\"drawingNo\":\"DWG-A\"}" >/dev/null
MES_ITEM2=$(msql "select id from \"Item\" where \"itemCode\"='$ITEM2';")
[ -n "$MES_ITEM2" ] && ok "MES 대응 품목 준비 $ITEM2" || ng "MES 품목 준비" "생성 실패"

# 8-1. 제품 생성 (Engineer)
PROD=$(plm_post "$PLM_ENGINEER_TOKEN" "$PLM/products" "{
  \"productCode\":\"$ITEM2\",\"productName\":\"C3 관통 검증 제품\",
  \"productType\":\"PRODUCT\",\"baseUom\":\"EA\",\"plantCode\":\"P1\"}")
PROD_ID=$(printf '%s' "$PROD" | jget id)
if [ -n "${PROD_ID:-}" ]; then
  ok "8-1 PLM 제품 생성 (Engineer) $ITEM2"
else
  ng "8-1 PLM 제품 생성" "응답=$(printf '%s' "$PROD" | head -c 300)"
fi

# 8-2. Revision 생성 (Engineer). effectiveFrom은 release 전제조건이라 여기서 채운다.
REV=$(plm_post "$PLM_ENGINEER_TOKEN" "$PLM/products/$PROD_ID/revisions" "{
  \"revisionCode\":\"C\",\"spec\":\"C3 무우회 관통 검증\",
  \"drawingNo\":\"DWG-C\",\"effectiveFrom\":\"2026-09-01\"}")
REV_ID=$(printf '%s' "$REV" | jget id)
[ -n "${REV_ID:-}" ] && ok "8-2 Revision C 생성 (Engineer)" \
  || ng "8-2 Revision 생성" "응답=$(printf '%s' "$REV" | head -c 300)"

# 8-3. submit (Engineer). DRAFT → IN_REVIEW
SUB=$(plm_post "$PLM_ENGINEER_TOKEN" "$PLM/revisions/$REV_ID/submit" '{}')
SUB_ST=$(printf '%s' "$SUB" | jget status)
[ "$SUB_ST" = "IN_REVIEW" ] && ok "8-3 submit (Engineer) → IN_REVIEW" \
  || ng "8-3 submit" "status=$SUB_ST 응답=$(printf '%s' "$SUB" | head -c 200)"

# 8-4. SoD 음성 검증. 작성자가 자기 Revision을 review하면 403이어야 한다.
SOD=$(plm_post_code "$PLM_ENGINEER_TOKEN" "$PLM/revisions/$REV_ID/review" '{"comment":"SoD 위반 시도"}')
[ "$SOD" = "403" ] && ok "8-4 SoD 차단 확인 — 작성자 자기검토 403" \
  || ng "8-4 SoD 차단" "403이어야 한다. 실제=$SOD"

# 8-5. review (Reviewer)
RVW=$(plm_post "$PLM_REVIEWER_TOKEN" "$PLM/revisions/$REV_ID/review" '{"comment":"검토 완료. 도면 DWG-C 확인"}')
RVW_BY=$(printf '%s' "$RVW" | jget reviewedBy)
[ -n "${RVW_BY:-}" ] && ok "8-5 review (Reviewer) reviewedBy=$RVW_BY" \
  || ng "8-5 review" "응답=$(printf '%s' "$RVW" | head -c 300)"

# 8-6. release (Approver). 이 호출이 Outbox 이벤트를 발생시킨다 — 유일한 정당 트리거다.
REL=$(plm_post "$PLM_APPROVER_TOKEN" "$PLM/revisions/$REV_ID/release" '{"comment":"승인 릴리즈"}')
REL_ST=$(printf '%s' "$REL" | jget status)
[ "$REL_ST" = "RELEASED" ] && ok "8-6 release (Approver) → RELEASED" \
  || ng "8-6 release" "status=$REL_ST 응답=$(printf '%s' "$REL" | head -c 300)"

# 8-7. Outbox에 업무 트리거로 적재됐는지 확인한다. 읽기만 한다(쓰기 금지).
PLM_DB="${POSTGRES_DB:-axedp}"
REL_EVT=$(ax_psql_trim "$PLM_DB" "select id from plm.outbox
  where type='com.ax.plm.revision.released.v1'
    and payload->'data'->>'productCode'='$ITEM2' order by time desc limit 1;")
[ -n "$REL_EVT" ] && ok "8-7 PLM Outbox 적재 (업무 릴리즈가 트리거) $REL_EVT" \
  || ng "8-7 Outbox 적재" "release가 이벤트를 남기지 않았다"

# 8-8. 릴레이가 MES에 전달할 때까지 폴링한다. 기본 주기 2초.
MES_REV=""
for i in $(seq 1 15); do
  MES_REV=$(msql "select revision from \"Item\" where \"itemCode\"='$ITEM2';")
  [ "$MES_REV" = "C" ] && break
  sleep 2
done
if [ "$MES_REV" = "C" ]; then
  ok "8-8 PLM 릴레이 → MES 품목 개정 자동 반영 (A → C)"
  MES_DWG2=$(msql "select \"drawingNo\" from \"Item\" where \"itemCode\"='$ITEM2';")
  [ "$MES_DWG2" = "DWG-C" ] && ok "8-9 도면번호 자동 반영" || ng "8-9 도면번호 자동 반영" "실제=$MES_DWG2"
  INBOX_CNT=$(msql "select count(*) from \"MesInboxEvent\" where \"eventId\"='$REL_EVT';")
  [ "${INBOX_CNT:-0}" -ge 1 ] && ok "8-10 MES Inbox 기록 (릴레이 발행 Event)" || ng "8-10 Inbox 기록" "0건"
  PUBLISHED=$(ax_psql_trim "$PLM_DB" "select case when published_at is null then 'no' else 'yes' end from plm.outbox where id='$REL_EVT';")
  [ "$PUBLISHED" = "yes" ] && ok "8-11 PLM Outbox publishedAt 갱신 (전달 완료)" || ng "8-11 publishedAt" "미갱신"
else
  ATT=$(ax_psql_trim "$PLM_DB" "select attempts from plm.outbox where id='$REL_EVT';")
  ng "8-8 릴레이 자동 반영" "30초 내 미반영. attempts=$ATT"
  echo "  확인. PLM 기동 시 OUTBOX_TRANSPORT=http 와"
  echo "        OUTBOX_HTTP_REVISION_RELEASED_URL=$MES/internal/events/plm-revision-released 설정 여부"
fi

step "9. 무우회 자가 검사 (ADR-022 P-B5)"
# 스크립트 자신이 우회 경로를 갖고 있지 않은지 검사한다. 판정의 자기 증명이다.
SELF="$HERE/$(basename "$0")"
BYPASS=$(grep -cE "insert into +[a-z_]+\.outbox|INSERT INTO +[a-z_]+\.outbox" "$SELF" || true)
[ "${BYPASS:-0}" = "0" ] && ok "Outbox 직접 INSERT 0건" || ng "무우회 검사" "직접 INSERT ${BYPASS}건 잔존"
DIRECT=$(grep -cE 'post +"\$MES/internal/events/plm-revision-released"' "$SELF" || true)
# Step 2·5·6·7은 MES 수신 계약 검증 목적의 의도된 직접 호출이므로 관통이 아닌 구간 검증으로 표기한다.
echo "  참고. MES 수신 엔드포인트 직접 호출 ${DIRECT}건 — Step 2·5·6·7 구간 검증용. Step 8 관통 경로에는 없다."

step "10. PLM→MDM 위임 투영 검증 (D-PLM-01 · ADR-023 V-1~V-8)"
# ⚠ C3 관통 판정과 분리된 별도 인수 기준이다(문서 23 §5). C3의 PASS/FAIL/SKIP에 집계하지 않는다.
# 기본 OFF. Codex가 R-2(PLM 릴레이 2-대상)를 배선하고 MDM 마이그레이션이 적용된 뒤 활성한다.
#   활성:  CHECK_MDM_PROJECTION=1 ./wave3-e2e-plm-mes.sh
# 시작점은 Step 8의 업무 릴리즈(무우회)다. 그 release가 PLM 릴레이를 통해 MDM 위임까지 닿았는지 확인한다.
if [ "${CHECK_MDM_PROJECTION:-0}" != "1" ]; then
  echo "  건너뜀 — CHECK_MDM_PROJECTION=1 로 활성한다 (R-2 배선 + MDM 마이그레이션 적용 후). C3 판정과 무관."
else
  MDM_DB="${POSTGRES_DB:-axedp}"
  # V-1 신규 투영: Step 8 release 결과가 릴레이로 MDM에 투영됐는지 폴링한다.
  MDM_REV=""
  for i in $(seq 1 15); do
    MDM_REV=$(ax_psql_trim "$MDM_DB" "select revision from mdm.items where item_code='$ITEM2';")
    [ -n "$MDM_REV" ] && break
    sleep 2
  done
  if [ -z "$MDM_REV" ]; then
    dng "V-1 MDM 투영" "release가 MDM에 반영되지 않았다. PLM 릴레이가 OUTBOX_HTTP_MDM_ITEM_PROJECTION_URL로 보내는지, MDM 마이그레이션 적용 여부를 확인한다"
  else
    dok "V-1 MDM 투영 반영 (item_code=$ITEM2, revision=$MDM_REV)"
    # V-2 원천 상관키 보존: source_system=PLM, source_ref_id=PLM Product.id
    SRC_SYS=$(ax_psql_trim "$MDM_DB" "select source_system from mdm.items where item_code='$ITEM2';")
    SRC_REF=$(ax_psql_trim "$MDM_DB" "select source_ref_id from mdm.items where item_code='$ITEM2';")
    [ "$SRC_SYS" = "PLM" ] && dok "V-2 source_system=PLM" || dng "V-2 source_system" "실제=$SRC_SYS"
    [ "$SRC_REF" = "$PROD_ID" ] && dok "V-2 source_ref_id=PLM Product.id 보존" || dng "V-2 source_ref_id" "실제=$SRC_REF 기대=$PROD_ID"
    # V-4 단조 검사 근거: source_revision이 반영 개정과 일치
    SRC_REV=$(ax_psql_trim "$MDM_DB" "select source_revision from mdm.items where item_code='$ITEM2';")
    [ -n "$SRC_REV" ] && dok "V-4 source_revision 기록 ($SRC_REV)" || dng "V-4 source_revision" "미기록"
    # V-6 발행자 단일: MDM Outbox에 com.ax.mdm.item.* 존재
    MDM_EVT=$(ax_psql_trim "$MDM_DB" "select count(*) from mdm.outbox where type like 'com.ax.mdm.item.%' and payload->'data'->>'itemCode'='$ITEM2';")
    # 주의. bash 3.2(macOS)는 "$VAR건"처럼 뒤에 멀티바이트가 붙으면 변수명을 오인해 unbound가 난다. 반드시 ${VAR}.
    [ "${MDM_EVT:-0}" -ge 1 ] 2>/dev/null && dok "V-6 MDM이 com.ax.mdm.item.* 발행 (${MDM_EVT}건)" || dng "V-6 MDM 발행" "0건"
    # V-6 역: PLM Outbox에 com.ax.mdm.* 0건 (PLM은 자기 이벤트만 발행)
    PLM_MDM_EVT=$(ax_psql_trim "$MDM_DB" "select count(*) from plm.outbox where type like 'com.ax.mdm.%';")
    [ "${PLM_MDM_EVT:-0}" = "0" ] && dok "V-6 PLM Outbox에 com.ax.mdm.* 0건 (발행자 단일)" || dng "V-6 발행자 단일" "PLM이 mdm 이벤트 ${PLM_MDM_EVT}건 발행 — ADR-020 b안 위반"
    # V-5 역방향 상관: PLM Product.legacyMdmItemId = MDM item id
    MDM_ID=$(ax_psql_trim "$MDM_DB" "select id from mdm.items where item_code='$ITEM2';")
    PLM_LEGACY=$(ax_psql_trim "$MDM_DB" "select legacy_mdm_item_id from plm.products where id='$PROD_ID';" 2>/dev/null)
    if [ -n "$PLM_LEGACY" ]; then
      [ "$PLM_LEGACY" = "$MDM_ID" ] && dok "V-5 역방향 상관 (PLM.legacyMdmItemId=MDM.id)" || dng "V-5 역방향 상관" "PLM=$PLM_LEGACY MDM=$MDM_ID"
    else
      echo "  D-INFO  V-5 legacyMdmItemId 미기록 — R-2-3(응답 mdmItemId 기록) 확인. 컬럼명이 다르면 이 검사는 조정한다."
    fi
    # ── V-2 · V-3 · V-4 · V-7 (D-PLM-02) ────────────────────────────────
    # 위임 계약의 멱등·재처리·단조·회사경계를 실경로로 확인한다.
    # 여기서는 위임 엔드포인트(계약 자체)를 호출한다 — mdm.items 직접 INSERT가 아니므로 V-8과 무관하다.
    # 대상 품목은 Step 8의 업무 릴리즈가 만든 것(무우회 시작점)을 그대로 쓴다.
    MDM_API="${MDM_BASE:-http://localhost:4010/api/v1}"
    if [ -z "${PLM_ENGINEER_TOKEN:-}" ]; then
      echo "  D-INFO  V-2·V-3·V-7 생략 — PLM_ENGINEER_TOKEN 없음(Step 8 토큰 확보 실패)"
    else
      # 재처리 요청 본문. **원장에 실제 반영된 값 그대로** 구성해야 "동일 내용 재전송"이 성립한다.
      # 임의 값으로 만들면 changed()가 참이 되어 UPDATED가 나오는데, 이는 제품 결함이 아니라 검사 오류다.
      # ⚠ ax_psql_trim은 `tr -d ' '`라 공백이 든 값(품목명·규격)을 파괴한다. 여기서는 절대 쓰지 않는다.
      #   대신 SQL이 JSON을 직접 만들고 원문 그대로 받는다.
      PROJ_ROW=$(ax_psql "$MDM_DB" "select json_build_object('productName',item_name,'productNameEn',item_name_en,'itemType',item_type,'itemGroup',item_group,'baseUom',base_uom,'spec',spec,'drawingNo',drawing_no,'plantCode',plant_code)::text from mdm.items where item_code='$ITEM2';" | tr -d '\n')
      proj_body() { # $1=revisionCode $2=companyCode
        SRC_REF="$PROD_ID" ITEM_CODE="$ITEM2" REVC="$1" COMPANY="$2" ROW="$PROJ_ROW" python3 -c '
import json, os
row = json.loads(os.environ["ROW"]) if os.environ.get("ROW","").strip() else {}
b = {"sourceSystem":"PLM","sourceRefId":os.environ["SRC_REF"],"productCode":os.environ["ITEM_CODE"],
     "itemType":row.get("itemType") or "PRODUCT","baseUom":row.get("baseUom") or "EA",
     "productName":row.get("productName") or "",
     "revisionCode":os.environ["REVC"],"companyCode":os.environ["COMPANY"]}
# 선택 필드는 원장에 값이 있을 때만 싣는다(빠뜨리면 null 덮어쓰기가 되어 changed()가 참이 된다)
for k in ("productNameEn","itemGroup","spec","drawingNo","plantCode"):
    if row.get(k): b[k] = row[k]
print(json.dumps(b, ensure_ascii=False))'
      }
      proj_call() { # $1=IdempotencyKey $2=revisionCode $3=companyCode → "HTTP<code> <body>"
        curl -s -w ' HTTPCODE:%{http_code}' -X POST "$MDM_API/internal/plm/item-projection" \
          -H "Authorization: Bearer $PLM_ENGINEER_TOKEN" -H 'content-type: application/json' \
          -H "Idempotency-Key: $1" -d "$(proj_body "$2" "$3")"
      }
      jfield() { python3 -c 'import sys,json,re
s=sys.stdin.read(); s=re.sub(r" HTTPCODE:\d+$","",s.strip())
try: print(json.loads(s).get(sys.argv[1],""))
except Exception: print("")' "$1" 2>/dev/null; }
      hcode() { printf '%s' "$1" | sed -n 's/.*HTTPCODE:\([0-9]*\)$/\1/p'; }

      ITEMS_BEFORE=$(ax_psql_trim "$MDM_DB" "select count(*) from mdm.items where item_code='$ITEM2';")
      EVT_BEFORE=$(ax_psql_trim "$MDM_DB" "select count(*) from mdm.outbox where type like 'com.ax.mdm.item.%' and payload->'data'->>'itemCode'='$ITEM2';")

      # V-3 재처리 안전. 새 Idempotency-Key + 동일 내용 → NOOP_SAME, 이벤트 추가 없음.
      KEY_A=$(python3 -c 'import uuid;print(uuid.uuid4())')
      R3=$(proj_call "$KEY_A" C 1000)
      A3=$(printf '%s' "$R3" | jfield action)
      [ "$A3" = "NOOP_SAME" ] && dok "V-3 재처리 안전 (동일내용 재전송 → NOOP_SAME)" \
        || dng "V-3 재처리 안전" "action=$A3 http=$(hcode "$R3")"

      # V-2 멱등. 같은 Idempotency-Key 2회 → 저장 응답 재생(동일 본문), 행·이벤트 불변.
      KEY_B=$(python3 -c 'import uuid;print(uuid.uuid4())')
      R2a=$(proj_call "$KEY_B" C 1000); R2b=$(proj_call "$KEY_B" C 1000)
      # 저장 응답은 JSONB로 보관돼 재생 시 키 순서가 달라진다. 문자열이 아니라 파싱해 비교한다.
      SAME2=$(A="$(printf '%s' "$R2a" | sed 's/ HTTPCODE:[0-9]*$//')" B="$(printf '%s' "$R2b" | sed 's/ HTTPCODE:[0-9]*$//')" python3 -c '
import json, os
try:
    a, b = json.loads(os.environ["A"]), json.loads(os.environ["B"])
except Exception:
    print("parse-error"); raise SystemExit
print("same" if a == b and a else "diff")')
      [ "$SAME2" = "same" ] && dok "V-2 멱등 (동일 Idempotency-Key 2회 → 저장 응답 재생, 키순서 무관 동일)" \
        || dng "V-2 멱등" "$SAME2. http=$(hcode "$R2a")/$(hcode "$R2b")"

      # V-4 단조(완전). C 반영 후 B 요청 → NOOP_STALE, 원장 개정 불변.
      KEY_C=$(python3 -c 'import uuid;print(uuid.uuid4())')
      R4=$(proj_call "$KEY_C" B 1000)
      A4=$(printf '%s' "$R4" | jfield action)
      REV_AFTER=$(ax_psql_trim "$MDM_DB" "select revision from mdm.items where item_code='$ITEM2';")
      { [ "$A4" = "NOOP_STALE" ] && [ "$REV_AFTER" = "C" ]; } \
        && dok "V-4 단조 검사 (C 반영 후 B 요청 → NOOP_STALE, 원장 불변)" \
        || dng "V-4 단조 검사" "action=$A4 revision=$REV_AFTER http=$(hcode "$R4")"

      # V-7 회사 경계. 토큰 클레임(1000)과 본문(2000) 불일치 → 403.
      KEY_D=$(python3 -c 'import uuid;print(uuid.uuid4())')
      R7=$(proj_call "$KEY_D" C 2000)
      [ "$(hcode "$R7")" = "403" ] && dok "V-7 회사 경계 (토큰 1000 ≠ 본문 2000 → 403)" \
        || dng "V-7 회사 경계" "http=$(hcode "$R7") (403 기대)"

      # 부작용 없음 확인. 위 4건은 원장·이벤트를 늘리면 안 된다.
      ITEMS_AFTER=$(ax_psql_trim "$MDM_DB" "select count(*) from mdm.items where item_code='$ITEM2';")
      EVT_AFTER=$(ax_psql_trim "$MDM_DB" "select count(*) from mdm.outbox where type like 'com.ax.mdm.item.%' and payload->'data'->>'itemCode'='$ITEM2';")
      { [ "$ITEMS_AFTER" = "$ITEMS_BEFORE" ] && [ "$EVT_AFTER" = "$EVT_BEFORE" ]; } \
        && dok "V-2·V-3·V-4 부작용 없음 (품목 ${ITEMS_AFTER}건·이벤트 ${EVT_AFTER}건 불변)" \
        || dng "재처리 부작용" "품목 ${ITEMS_BEFORE}→${ITEMS_AFTER} 이벤트 ${EVT_BEFORE}→${EVT_AFTER}"
    fi
  fi
  # V-8 무우회 자가검사: 이 스크립트가 mdm.items에 직접 INSERT하지 않는다
  SELF10="$HERE/$(basename "$0")"
  MDMBYPASS=$(grep -cE "insert into +mdm\.items|INSERT INTO +mdm\.items" "$SELF10" || true)
  [ "${MDMBYPASS:-0}" = "0" ] && dok "V-8 mdm.items 직접 INSERT 0건" || dng "V-8 무우회" "직접 INSERT ${MDMBYPASS}건"
  printf '  --- 위임(D-PLM-01) 결과: D-PASS %s · D-FAIL %s ---\n' "$DPASS" "$DFAIL"
fi

printf '\n=== 결과 ===\n  PASS %s · FAIL %s · SKIP %s\n' "$PASS" "$FAIL" "$SKIP"
logf "  결과  PASS $PASS · FAIL $FAIL · SKIP $SKIP · D-PASS $DPASS · D-FAIL $DFAIL"
if [ "$FAIL" != "0" ] || [ "$SKIP" != "0" ] || [ "${DFAIL:-0}" != "0" ]; then
  printf '  실패·건너뜀 이력을 남겼다: %s\n' "$RUNLOG"
  printf '  D-TEST-02 분석: grep -A3 "════ RUN" %s | tail -40\n' "$RUNLOG"
fi
printf '  품목 %s · 작업지시 %s · %s · Event %s\n' "${ITEM_CODE:-}" "${WO1_ID:-}" "${WO2_ID:-}" "${EVT_ID:-}"
if [ "${CHECK_MDM_PROJECTION:-0}" = "1" ]; then
  printf '  위임(D-PLM-01)  D-PASS %s · D-FAIL %s  (C3 관통과 별도 판정)\n' "$DPASS" "$DFAIL"
fi
if [ "$FAIL" = 0 ] && [ "$SKIP" = 0 ]; then
  echo "  C3 Design-to-Release 무우회 관통 성공 (ADR-022 P-B5 충족)"
  echo "  다음. P-B6 제3자 재현 — 작성자가 아닌 주체가 이 스크립트를 수정 없이 1회 실행해야 100% 확정이다."
  echo "        재현 결과는 AX-PLM/domains/core/ 에 실행 주체·일시·PASS/FAIL/SKIP으로 기록한다."
elif [ "$SKIP" -gt 0 ]; then
  echo "  SKIP ${SKIP}건. ADR-022 P-B6에 따라 SKIP은 PASS로 집계하지 않는다. 관통 미판정이다."
else
  echo "  실패 항목을 확인한다"
fi
exit "$FAIL"
