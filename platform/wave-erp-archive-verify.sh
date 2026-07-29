#!/usr/bin/env bash
# ERP Event Archive 보관 실증 (문서 26 §8-3 잔여분). 소유자. Claude (Platform Team).
#
# erp 스키마 마이그레이션 적용 → ERP 기동 → 업무 API(수주 생성·확정)로 이벤트 발생 →
# archive.event_log에 /domains/erp 원문이 남는지 확인한다.
#
# ⚠ P-B5 무우회. erp.outbox·archive.event_log에 직접 INSERT하지 않는다. 시작점은 ERP 업무 API다.
# ⚠ P-B9. 보관 결과는 소비 실적이 아니다.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ERP_BASE="${ERP_BASE:-http://localhost:4020/api/v1}"
ERP_LOG="${ERP_LOG:-/tmp/erp-run.log}"
ARCHIVE_ENV="${ARCHIVE_ENV:-/tmp/archive-env.sh}"

set -a; . "$HERE/.env.dev"; set +a
U="${POSTGRES_USER}"; P="${POSTGRES_PASSWORD}"; H="${POSTGRES_HOST:-localhost}"; PT="${POSTGRES_PORT:-5432}"
DB="${POSTGRES_DB:-axedp}"

PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  PASS  %s\n' "$1"; }
ng()   { FAIL=$((FAIL+1)); printf '  FAIL  %s :: %s\n' "$1" "$2"; }
step() { printf '\n=== %s ===\n' "$1"; }
uuid() { python3 -c 'import uuid;print(uuid.uuid4())'; }
Q()    { PGPASSWORD="$P" psql -h "$H" -p "$PT" -U "$U" -d "$DB" -tAc "$1"; }
QF()   { PGPASSWORD="$P" psql -h "$H" -p "$PT" -U "$U" -d "$DB" -v ON_ERROR_STOP=1 -f "$1"; }
jid()  { python3 -c 'import sys,json;print(json.load(sys.stdin).get("id",""))' 2>/dev/null; }

step "1. erp 마이그레이션 적용 (원장 기반 1회성)"
Q "create table if not exists public.erp_schema_migrations (filename text primary key, applied_at timestamptz not null default now());" >/dev/null
for m in 001_erp_init.sql 002_erp_fulfillment.sql 003_erp_billing.sql 004_erp_ar.sql 005_event_archive.sql; do
  f="$HERE/apps/erp/db/migrations/$m"
  [ -f "$f" ] || { echo "  파일 없음 $m"; continue; }
  if [ "$(Q "select 1 from public.erp_schema_migrations where filename='$m';")" = "1" ]; then
    echo "  건너뜀 $m (원장 기적용)"; continue
  fi
  if QF "$f" >/dev/null 2>/tmp/erp-mig-err.txt; then
    Q "insert into public.erp_schema_migrations(filename) values('$m') on conflict do nothing;" >/dev/null
    echo "  적용 $m"
  else
    ng "마이그레이션 $m" "$(head -2 /tmp/erp-mig-err.txt | tr '\n' ' ')"; exit 1
  fi
done
HAS_COL=$(Q "select count(*) from information_schema.columns where table_schema='erp' and table_name='outbox' and column_name='archived_at';")
[ "$HAS_COL" = "1" ] && ok "erp.outbox.archived_at 존재" || { ng "archived_at" "005 적용 실패"; exit 1; }

step "2. ERP 기동 (아카이브 env 주입)"
if curl -sf "$ERP_BASE/health" >/dev/null 2>&1; then
  ok "ERP 이미 기동 중"
else
  [ -f "$ARCHIVE_ENV" ] || { ng "아카이브 env" "$ARCHIVE_ENV 없음 — seed-archive-client.sh 후 생성한다"; exit 1; }
  nohup bash -c ". '$ARCHIVE_ENV'; cd '$HERE' && ./wave1-erp-run.sh" > "$ERP_LOG" 2>&1 &
  for i in $(seq 1 40); do
    curl -sf "$ERP_BASE/health" >/dev/null 2>&1 && break
    sleep 3
  done
  curl -sf "$ERP_BASE/health" >/dev/null 2>&1 && ok "ERP 기동 ($ERP_BASE)" || { ng "ERP 기동" "로그: tail $ERP_LOG"; exit 1; }
fi

step "3. 업무 API로 이벤트 발생 (무우회 시작점)"
BEFORE_OUT=$(Q "select count(*) from erp.outbox;")
BEFORE_ARC=$(Q "select count(*) from archive.event_log where source='/domains/erp';")
RUN=$(date -u +%s)
CUST=$(curl -s -X POST "$ERP_BASE/customers" -H 'content-type: application/json' -H "Idempotency-Key: $(uuid)" \
  -d "{\"customerName\":\"아카이브검증고객-$RUN\",\"companyCode\":\"1000\",\"currency\":\"KRW\"}" | jid)
[ -n "$CUST" ] && ok "고객 생성 $CUST" || { ng "고객 생성" "응답에 id 없음"; exit 1; }

SO=$(curl -s -X POST "$ERP_BASE/sales-orders" -H 'content-type: application/json' -H "Idempotency-Key: $(uuid)" \
  -d "{\"customerId\":\"$CUST\",\"companyCode\":\"1000\",\"currency\":\"KRW\",\"lines\":[{\"lineNo\":1,\"itemId\":\"$(uuid)\",\"quantity\":\"10\",\"uom\":\"EA\",\"unitPrice\":\"1000\"}]}" | jid)
[ -n "$SO" ] && ok "수주 생성 $SO" || { ng "수주 생성" "응답에 id 없음"; exit 1; }

CONF=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$ERP_BASE/sales-orders/$SO/confirm" -H 'content-type: application/json' -H "Idempotency-Key: $(uuid)" \
  -d "{\"warehouseCode\":\"WH-ARCHIVE-$RUN\"}")
# A || B && C || D 는 (((A||B)&&C)||D)로 묶여 의도와 어긋나기 쉽다. 조건문으로 명시한다.
if [ "$CONF" = "200" ] || [ "$CONF" = "201" ]; then
  ok "수주 확정 (HTTP $CONF) — 이벤트 발행"
else
  ng "수주 확정" "HTTP $CONF"
fi

step "4. 릴레이 대기 후 보관 확인"
sleep 10
AFTER_OUT=$(Q "select count(*) from erp.outbox;")
ARCHIVED=$(Q "select count(*) from erp.outbox where archived_at is not null;")
UNARCHIVED=$(Q "select count(*) from erp.outbox where archived_at is null;")
AFTER_ARC=$(Q "select count(*) from archive.event_log where source='/domains/erp';")

echo "  erp.outbox   ${BEFORE_OUT} → ${AFTER_OUT} (보관완료 ${ARCHIVED} · 미보관 ${UNARCHIVED})"
echo "  archive(erp) ${BEFORE_ARC} → ${AFTER_ARC}"

[ "${AFTER_OUT:-0}" -gt "${BEFORE_OUT:-0}" ] 2>/dev/null \
  && ok "업무 API가 Outbox 이벤트를 만들었다" || ng "Outbox 적재" "증가 없음"
[ "${UNARCHIVED:-1}" = "0" ] && ok "erp.outbox 전건 보관 (미보관 0)" || ng "보관 누락" "미보관 ${UNARCHIVED}건"
[ "${AFTER_ARC:-0}" -gt "${BEFORE_ARC:-0}" ] 2>/dev/null \
  && ok "archive.event_log에 /domains/erp 원문 적재 (${BEFORE_ARC}→${AFTER_ARC})" || ng "아카이브 적재" "증가 없음"

# 봉투 원문 보존 — outbox와 archive의 type이 일치해야 한다.
MISMATCH=$(Q "select count(*) from erp.outbox o join archive.event_log e on e.event_id = o.id where o.archived_at is not null and e.type <> o.type;")
[ "${MISMATCH:-1}" = "0" ] && ok "type 원본 동일 (불일치 0건)" || ng "type 동일성" "불일치 ${MISMATCH}건"

step "5. 결과"
printf '  PASS %s · FAIL %s\n' "$PASS" "$FAIL"
printf '  ⚠ P-B9 — 보관은 소비 실적이 아니다.\n'
[ "$FAIL" = "0" ] && echo "  ERP 아카이브 보관 실증 통과" || echo "  실패 항목을 확인한다"
exit "$FAIL"
