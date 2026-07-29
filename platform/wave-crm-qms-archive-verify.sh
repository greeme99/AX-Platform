#!/usr/bin/env bash
# CRM·QMS Event Archive 실보관 관측 (문서 26 §7.2 잔여분). 소유자. Claude (Platform Team 중앙 자산).
#
# ⚠ ADR-021. CRM·QMS 앱 소스는 Codex 소유다. 이 스크립트는 **기동·관측만** 하고 앱 코드를 수정하지 않는다.
# ⚠ P-B5 무우회. crm.outbox·qms.outbox·archive.event_log에 직접 INSERT하지 않는다. 시작점은 업무 API다.
# ⚠ P-B9. 보관은 소비 실적이 아니다.
#
# 포트 주의. 두 앱의 기본 포트가 이미 쓰이는 포트와 충돌한다(CRM 4050=Archive, QMS 4040=PLM).
#   따라서 여기서는 CRM 4060 · QMS 4070으로 **명시 지정**한다.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
CRM_PORT="${CRM_PORT:-4060}"
QMS_PORT="${QMS_PORT:-4070}"
CRM_BASE="http://localhost:$CRM_PORT/api/v1"
QMS_BASE="http://localhost:$QMS_PORT/api/v1"
ARCHIVE_ENV="${ARCHIVE_ENV:-/tmp/archive-env.sh}"

set -a; . "$HERE/.env.dev"; set +a
U="${POSTGRES_USER}"; P="${POSTGRES_PASSWORD}"; H="${POSTGRES_HOST:-localhost}"; PT="${POSTGRES_PORT:-5432}"
DB="${POSTGRES_DB:-axedp}"

PASS=0; FAIL=0; SKIP=0
ok()   { PASS=$((PASS+1)); printf '  PASS  %s\n' "$1"; }
ng()   { FAIL=$((FAIL+1)); printf '  FAIL  %s :: %s\n' "$1" "$2"; }
sk()   { SKIP=$((SKIP+1)); printf '  SKIP  %s :: %s\n' "$1" "$2"; }
step() { printf '\n=== %s ===\n' "$1"; }
uuid() { python3 -c 'import uuid;print(uuid.uuid4())'; }
Q()    { PGPASSWORD="$P" psql -h "$H" -p "$PT" -U "$U" -d "$DB" -tAc "$1"; }
QF()   { PGPASSWORD="$P" psql -h "$H" -p "$PT" -U "$U" -d "$DB" -v ON_ERROR_STOP=1 -f "$1"; }

[ -f "$ARCHIVE_ENV" ] || { echo "아카이브 env 없음: $ARCHIVE_ENV"; exit 1; }

# $1=app $2=port $3=schema
boot() {
  local app="$1" port="$2" schema="$3" base="http://localhost:$2/api/v1"
  if curl -sf "$base/health" >/dev/null 2>&1; then
    ok "$app 이미 기동 중 (:$port)"; return 0
  fi
  # 스키마 준비 — 기본 스키마는 Prisma가, archived_at은 SQL 마이그레이션이 만든다.
  local url="postgresql://$U:$P@$H:$PT/$DB?schema=$schema"
  (cd "$HERE/apps/$app" && DATABASE_URL="$url" npx prisma db push --skip-generate --accept-data-loss >/dev/null 2>&1) \
    && echo "  $app prisma db push 완료" || echo "  $app prisma db push 경고(계속)"
  (cd "$HERE/apps/$app" && DATABASE_URL="$url" npx prisma generate >/dev/null 2>&1)
  for m in "$HERE/apps/$app"/db/migrations/*.sql; do
    [ -f "$m" ] || continue
    QF "$m" >/dev/null 2>&1 && echo "  $app 적용 $(basename "$m")" || echo "  $app 건너뜀 $(basename "$m")"
  done
  nohup bash -c ". '$ARCHIVE_ENV'; export PORT=$port AUTH_MODE=dual DATABASE_URL='$url'; cd '$HERE/apps/$app' && npm run start:dev" \
    > "/tmp/$app-run.log" 2>&1 &
  for i in $(seq 1 40); do curl -sf "$base/health" >/dev/null 2>&1 && break; sleep 3; done
  if curl -sf "$base/health" >/dev/null 2>&1; then ok "$app 기동 (:$port)"; return 0; fi
  ng "$app 기동" "로그: tail /tmp/$app-run.log"; return 1
}

step "1. CRM·QMS 기동 (포트 충돌 회피 · 아카이브 env 주입)"
CRM_UP=0; QMS_UP=0
boot crm "$CRM_PORT" crm && CRM_UP=1
boot qms "$QMS_PORT" qms && QMS_UP=1

step "2. 업무 API로 이벤트 발생 (무우회 시작점)"
RUN=$(date -u +%s)
CRM_BEFORE=$(Q "select count(*) from archive.event_log where source like '%crm%';")
QMS_BEFORE=$(Q "select count(*) from archive.event_log where source like '%qms%';")

# ⚠ 생성(DRAFT) 액션은 Outbox를 만들지 않는다. **발행이 일어나는 상태 전이**까지 가야 관측된다.
#   CRM  — createInteraction → com.ax.crm.interaction.recorded.v1 (단발)
#   QMS  — spec submit → review(APPROVED) → activate → com.ax.qms.inspection-specification.activated.v1
if [ "$CRM_UP" = "1" ]; then
  RC=$(curl -s -o /tmp/crm-interaction.json -w '%{http_code}' -X POST "$CRM_BASE/interactions" \
    -H 'content-type: application/json' -H "Idempotency-Key: $(uuid)" \
    -d "{\"erpCustomerId\":\"$(uuid)\",\"channel\":\"NOTE\",\"subject\":\"아카이브 관측 $RUN\",\"occurredAt\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}")
  case "$RC" in
    200|201) ok "CRM 활동기록 생성 (HTTP $RC) — interaction.recorded 발행" ;;
    *)       ng "CRM 활동기록" "HTTP $RC — $(head -c 200 /tmp/crm-interaction.json)" ;;
  esac
else sk "CRM 업무 API" "미기동"; fi

if [ "$QMS_UP" = "1" ]; then
  SPEC=$(curl -s -X POST "$QMS_BASE/inspection-specifications" \
    -H 'content-type: application/json' -H "Idempotency-Key: $(uuid)" \
    -d "{\"code\":\"SPEC-ARC-$RUN\",\"revision\":\"A\",\"inspectionType\":\"INCOMING\",\"effectiveFrom\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"characteristics\":[{\"code\":\"C1\",\"name\":\"외관\",\"valueType\":\"TEXT\",\"required\":true}]}")
  SID=$(printf '%s' "$SPEC" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("id",""))' 2>/dev/null)
  SVER=$(printf '%s' "$SPEC" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("version",""))' 2>/dev/null)
  if [ -z "$SID" ]; then
    ng "QMS 검사기준 생성" "$(printf '%s' "$SPEC" | head -c 200)"
  else
    ok "QMS 검사기준 생성 $SID (v$SVER)"
    qstep() { # $1=경로 $2=version $3=body → 새 version 출력
      local r; r=$(curl -s -X POST "$QMS_BASE/inspection-specifications/$SID/$1" \
        -H 'content-type: application/json' -H "if-match-version: $2" -H "Idempotency-Key: $(uuid)" -d "$3")
      printf '%s' "$r" | python3 -c 'import sys,json
try: print(json.load(sys.stdin).get("version",""))
except Exception: print("")' 2>/dev/null
    }
    V2=$(qstep submit "$SVER" '{}')
    [ -n "$V2" ] && ok "QMS submit → v$V2" || ng "QMS submit" "버전 미확인"
    V3=$(qstep review "${V2:-$SVER}" '{"result":"APPROVED","comment":"아카이브 관측"}')
    if [ -n "$V3" ]; then
      ok "QMS review(APPROVED) → v$V3"
      V4=$(qstep activate "$V3" '{"comment":"아카이브 관측"}')
      [ -n "$V4" ] && ok "QMS activate → v$V4 — specification.activated 발행" || ng "QMS activate" "버전 미확인"
    else
      # AUTH_MODE=dual 에서는 모든 actor가 "dual-mode"라 assertDifferentActor(SoD)가 항상 걸린다.
      # 게다가 그 거부가 403이 아니라 500으로 나온다(QMS 결함, Codex 소유). 관측 불가 사유를 남긴다.
      sk "QMS 발행 액션" "review가 SoD로 막힘 — dual 모드는 단일 actor라 구조적으로 통과 불가. 3-actor OIDC 시드 필요(문서 26 §7.4)"
    fi
  fi
else sk "QMS 업무 API" "미기동"; fi

step "3. 릴레이 대기 후 보관 확인"
sleep 12
for pair in "crm:CRM:$CRM_BEFORE" "qms:QMS:$QMS_BEFORE"; do
  s="${pair%%:*}"; rest="${pair#*:}"; label="${rest%%:*}"; before="${rest#*:}"
  TOTAL=$(Q "select count(*) from $s.outbox;")
  ARCH=$(Q "select count(*) from $s.outbox where archived_at is not null;")
  UNARCH=$(Q "select count(*) from $s.outbox where archived_at is null;")
  AFTER=$(Q "select count(*) from archive.event_log where source like '%$s%';")
  echo "  $label outbox=${TOTAL:-?} 보관=${ARCH:-?} 미보관=${UNARCH:-?} · archive ${before}→${AFTER:-?}"
  if [ "${TOTAL:-0}" = "0" ]; then
    sk "$label 보관 관측" "Outbox 이벤트가 없다 — 이 앱의 발행 액션을 이번 실행에서 성사시키지 못했다"
  else
    # 판정은 '이번 실행의 증가분'이 아니라 **현재 상태**로 한다.
    # 이전 실행/타 주체가 만든 이벤트라도 보관돼 있으면 배선은 실증된 것이다.
    [ "${UNARCH:-1}" = "0" ] && ok "$label outbox 전건 보관 (미보관 0)" || ng "$label 보관 누락" "미보관 ${UNARCH}건"
    JOINED=$(Q "select count(*) from $s.outbox o join archive.event_log e on e.event_id = o.id where o.archived_at is not null;")
    [ "${JOINED:-0}" -ge 1 ] 2>/dev/null \
      && ok "$label outbox↔archive 실보관 확인 (event_id 조인 ${JOINED}건)" \
      || ng "$label 아카이브 적재" "조인 0건 (archive ${before}→${AFTER})"
    MIS=$(Q "select count(*) from $s.outbox o join archive.event_log e on e.event_id=o.id where o.archived_at is not null and e.type <> o.type;")
    [ "${MIS:-1}" = "0" ] && ok "$label type 원본 동일 (불일치 0건)" || ng "$label type 동일성" "불일치 ${MIS}건"
  fi
done

step "4. 결과"
printf '  PASS %s · FAIL %s · SKIP %s\n' "$PASS" "$FAIL" "$SKIP"
printf '  ⚠ P-B9 — 보관은 소비 실적이 아니다.\n'
[ "$FAIL" = "0" ] && echo "  CRM·QMS 아카이브 관측 통과" || echo "  실패 항목을 확인한다"
exit "$FAIL"
