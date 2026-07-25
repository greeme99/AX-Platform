#!/usr/bin/env bash
# Wave 1 ERP-WMS Order-to-Cash 실제 HTTP 연계를 수주부터 Invoice·AR·매출인식까지 검증한다.
set -uo pipefail

ERP_BASE="${ERP_BASE:-http://localhost:4020/api/v1}"
WMS_BASE="${WMS_BASE:-http://localhost:4030/api/v1}"

HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/lib/db-env.sh"
DB_NAME="${POSTGRES_DB:-axedp}"
PASS=0; FAIL=0

ok()   { PASS=$((PASS+1)); printf '  PASS  %s\n' "$1"; }
ng()   { FAIL=$((FAIL+1)); printf '  FAIL  %s :: %s\n' "$1" "$2"; }
step() { printf '\n=== %s ===\n' "$1"; }
uuid() { python3 -c 'import uuid;print(uuid.uuid4())'; }
jget() { python3 -c 'import sys,json;d=json.load(sys.stdin);print(eval("d"+sys.argv[1]))' "$1" 2>/dev/null; }
sql()  { ax_psql_trim "$DB_NAME" "$1"; }
sql_raw() { ax_psql "$DB_NAME" "$1"; }
post() {
  local url="$1" body="$2"
  curl -sf -X POST "$url" -H 'content-type: application/json' -H "Idempotency-Key: $(uuid)" -d "$body"
}
post_internal() {
  local url="$1" body="$2"
  curl -sf -X POST "$url" -H 'content-type: application/json' -d "$body"
}

RUN_ID="$(date -u +%Y%m%d%H%M%S)-$(uuid | cut -c1-8)"
WAREHOUSE_CODE="WH-${RUN_ID:0:14}"
LOCATION_CODE="ST-${RUN_ID:0:14}"
ITEM_ID="$(uuid)"
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

if ! ax_db_preflight "$DB_NAME"; then echo "정본 DB 확인 실패"; exit 1; fi

step "0. ERP와 WMS 서비스 응답 확인"
if ! curl -sf "$ERP_BASE/health" >/dev/null; then
  echo "ERP가 $ERP_BASE 에서 응답하지 않는다."
  exit 1
fi
if ! curl -sf "$WMS_BASE/health" >/dev/null; then
  echo "WMS가 $WMS_BASE 에서 응답하지 않는다."
  exit 1
fi
ok "ERP와 WMS health 응답"

step "1. WMS 기준정보와 판매재고 준비"
WAREHOUSE=$(post "$WMS_BASE/warehouses" "{\"warehouseCode\":\"$WAREHOUSE_CODE\",\"warehouseName\":\"Wave 1 $RUN_ID\",\"companyCode\":\"1000\"}")
[ -n "$WAREHOUSE" ] && ok "Warehouse $WAREHOUSE_CODE 생성" || { ng "Warehouse 생성" "응답 없음"; exit 1; }

LOCATION=$(post "$WMS_BASE/locations" "{\"warehouseCode\":\"$WAREHOUSE_CODE\",\"locationCode\":\"$LOCATION_CODE\",\"locationType\":\"STORAGE\"}")
[ -n "$LOCATION" ] && ok "Location $LOCATION_CODE 생성" || { ng "Location 생성" "응답 없음"; exit 1; }

ITEM_EVENT_ID="$(uuid)"
ITEM_EVENT=$(post_internal "$WMS_BASE/internal/events/mdm-item-upserted" "{\"specversion\":\"1.0\",\"id\":\"$ITEM_EVENT_ID\",\"source\":\"/domains/mdm\",\"type\":\"com.ax.mdm.item.created.v1\",\"time\":\"$NOW\",\"datacontenttype\":\"application/json\",\"data\":{\"id\":\"$ITEM_ID\",\"itemCode\":\"ITEM-$RUN_ID\",\"itemName\":\"Wave 1 Test Item\",\"itemType\":\"PRODUCT\",\"baseUom\":\"EA\",\"revision\":\"A\",\"status\":\"ACTIVE\",\"companyCode\":\"1000\"}}")
[ -n "$ITEM_EVENT" ] && ok "MDM Item Event 반영" || { ng "MDM Item Event" "응답 없음"; exit 1; }

RECEIPT_LINE_ID="$(uuid)"
RECEIPT=$(post "$WMS_BASE/goods-receipts" "{\"warehouseCode\":\"$WAREHOUSE_CODE\",\"referenceType\":\"MANUAL\",\"referenceNo\":\"WAVE1-$RUN_ID\",\"lines\":[{\"lineId\":\"$RECEIPT_LINE_ID\",\"itemId\":\"$ITEM_ID\",\"locationCode\":\"$LOCATION_CODE\",\"quantity\":\"100\",\"uom\":\"EA\"}]}")
RECEIPT_ID=$(printf '%s' "$RECEIPT" | jget "['id']")
[ -n "$RECEIPT_ID" ] && ok "Goods Receipt id=$RECEIPT_ID" || { ng "Goods Receipt 생성" "$RECEIPT"; exit 1; }
RECEIPT_CONFIRMED=$(post "$WMS_BASE/goods-receipts/$RECEIPT_ID/confirm" '{}')
RECEIPT_STATUS=$(printf '%s' "$RECEIPT_CONFIRMED" | jget "['status']")
[ "$RECEIPT_STATUS" = "CONFIRMED" ] && ok "판매재고 100 EA 입고 확정" || { ng "입고 확정" "$RECEIPT_CONFIRMED"; exit 1; }

step "2. ERP 고객과 수주 생성"
CUST=$(post "$ERP_BASE/customers" "{\"customerName\":\"Wave 1 고객 $RUN_ID\",\"companyCode\":\"1000\",\"currency\":\"KRW\"}")
CUST_ID=$(printf '%s' "$CUST" | jget "['id']")
[ -n "$CUST_ID" ] && ok "고객 id=$CUST_ID" || { ng "고객 생성" "$CUST"; exit 1; }

SO=$(post "$ERP_BASE/sales-orders" "{\"customerId\":\"$CUST_ID\",\"companyCode\":\"1000\",\"currency\":\"KRW\",\"lines\":[{\"lineNo\":1,\"itemId\":\"$ITEM_ID\",\"quantity\":\"10\",\"uom\":\"EA\",\"unitPrice\":\"1000\"}]}")
SO_ID=$(printf '%s' "$SO" | jget "['id']")
[ -n "$SO_ID" ] && ok "수주 id=$SO_ID" || { ng "수주 생성" "$SO"; exit 1; }

step "3. ERP 수주 확정과 WMS 출하지시 자동 수신"
CONF=$(post "$ERP_BASE/sales-orders/$SO_ID/confirm" "{\"warehouseCode\":\"$WAREHOUSE_CODE\"}")
[ -n "$CONF" ] && ok "ERP 수주 확정" || { ng "수주 확정" "응답 없음"; exit 1; }

SI_ID=$(sql "select id from erp.shipment_instructions where sales_order_id='$SO_ID' limit 1;")
SI_LINE=$(sql "select id from erp.shipment_instruction_lines where shipment_instruction_id='$SI_ID' limit 1;")
[ -n "$SI_ID" ] && [ -n "$SI_LINE" ] && ok "출하지시 id=$SI_ID" || { ng "출하지시 발행" "ERP 출하지시 없음"; exit 1; }

OUTBOUND_ID=""
for _ in {1..15}; do
  OUTBOUND_LIST=$(curl -sf "$WMS_BASE/outbound-orders" || true)
  OUTBOUND_ID=$(printf '%s' "$OUTBOUND_LIST" | python3 -c 'import json,sys; target=sys.argv[1]; rows=json.load(sys.stdin); print(next((x["id"] for x in rows if x["shipmentInstructionId"]==target), ""))' "$SI_ID" 2>/dev/null)
  [ -n "$OUTBOUND_ID" ] && break
  sleep 1
done
[ -n "$OUTBOUND_ID" ] && ok "WMS OutboundOrder id=$OUTBOUND_ID" || { ng "WMS 출하지시 수신" "15초 안에 OutboundOrder가 생성되지 않음"; exit 1; }

OUTBOUND=$(curl -sf "$WMS_BASE/outbound-orders/$OUTBOUND_ID")
OUTBOUND_LINE=$(printf '%s' "$OUTBOUND" | jget "['lines'][0]['lineId']")
[ -n "$OUTBOUND_LINE" ] && ok "WMS Outbound Line id=$OUTBOUND_LINE" || { ng "WMS Outbound Line" "$OUTBOUND"; exit 1; }

step "4. WMS 할당과 피킹과 Goods Issue"
ALLOCATED=$(post "$WMS_BASE/outbound-orders/$OUTBOUND_ID/allocate" '{"allowPartial":true}')
ALLOCATED_STATUS=$(printf '%s' "$ALLOCATED" | jget "['status']")
[ "$ALLOCATED_STATUS" = "ALLOCATED" ] && ok "재고 10 EA 할당" || { ng "재고 할당" "$ALLOCATED"; exit 1; }

PICKED=$(post "$WMS_BASE/outbound-orders/$OUTBOUND_ID/picks" "{\"lines\":[{\"outboundLineId\":\"$OUTBOUND_LINE\",\"locationCode\":\"$LOCATION_CODE\",\"quantity\":\"10\"}]}")
PICKED_STATUS=$(printf '%s' "$PICKED" | jget "['status']")
[ "$PICKED_STATUS" = "READY" ] && ok "재고 10 EA 피킹" || { ng "피킹" "$PICKED"; exit 1; }

ISSUE=$(post "$WMS_BASE/outbound-orders/$OUTBOUND_ID/goods-issues" "{\"lines\":[{\"outboundLineId\":\"$OUTBOUND_LINE\",\"quantity\":\"10\"}]}")
ISSUE_STATUS=$(printf '%s' "$ISSUE" | jget "['status']")
[ "$ISSUE_STATUS" = "ISSUED" ] && ok "WMS Goods Issue 완료" || { ng "Goods Issue" "$ISSUE"; exit 1; }

step "5. WMS Event 릴레이와 ERP 멱등 소비 검증"
ISSUED=""
for _ in {1..15}; do
  ISSUED=$(sql "select issued_qty from erp.sales_order_lines where sales_order_id='$SO_ID' limit 1;")
  [ "$(printf '%.0f' "${ISSUED:-0}")" = "10" ] && break
  sleep 1
done
[ "$(printf '%.0f' "${ISSUED:-0}")" = "10" ] && ok "ERP 출고수량 10 반영" || { ng "ERP Goods Issue 소비" "실제=$ISSUED"; exit 1; }

EVENT_PAYLOAD=$(sql_raw "select payload::text from wms.outbox where payload #>> '{data,refId}'='$SI_LINE' limit 1;")
EVENT_ID=$(printf '%s' "$EVENT_PAYLOAD" | jget "['id']")
[ -n "$EVENT_ID" ] && ok "WMS Goods Issue Event id=$EVENT_ID" || { ng "WMS Outbox Event" "payload 없음"; exit 1; }

REPLAY_CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$ERP_BASE/internal/events/wms-goods-issue" -H 'content-type: application/json' -d "$EVENT_PAYLOAD")
[ "$REPLAY_CODE" = "200" ] && ok "동일 Event 재전송 200" || ng "동일 Event 재전송" "HTTP $REPLAY_CODE"

SO_STATUS=$(sql "select status from erp.sales_orders where id='$SO_ID';")
[ "$SO_STATUS" = "ISSUED" ] && ok "ERP 수주 상태 ISSUED" || ng "ERP 수주 상태" "실제=$SO_STATUS"
DUE=$(sql "select count(*) from erp.billing_dues where sales_order_id='$SO_ID';")
[ "$DUE" = "1" ] && ok "Billing Due 1건으로 멱등 유지" || ng "Billing Due 멱등" "실제=$DUE"

step "6. ERP Invoice와 AR과 매출인식"
INV=$(post "$ERP_BASE/invoices" "{\"salesOrderId\":\"$SO_ID\"}")
INV_ID=$(printf '%s' "$INV" | jget "['id']")
[ -n "$INV_ID" ] && ok "Invoice id=$INV_ID" || { ng "Invoice 발행" "$INV"; exit 1; }

TOTAL=$(sql "select total_amount from erp.invoices where id='$INV_ID';")
[ "$(printf '%.0f' "${TOTAL:-0}")" = "10000" ] && ok "Invoice 금액 10000" || ng "Invoice 금액" "실제=$TOTAL"
DUE_BILLED=$(sql "select count(*) from erp.billing_dues where sales_order_id='$SO_ID' and status='BILLED';")
[ "$DUE_BILLED" = "1" ] && ok "Billing Due BILLED 전이" || ng "Billing Due 전이" "실제=$DUE_BILLED"
AR=$(sql "select count(*) from erp.ar_entries where invoice_id='$INV_ID';")
[ "$AR" = "1" ] && ok "AR 채권 1건 생성" || ng "AR 채권" "실제=$AR"
REV=$(sql "select count(*) from erp.revenue_recognitions where invoice_id='$INV_ID';")
[ "$REV" = "1" ] && ok "매출인식 1건 생성" || ng "매출인식" "실제=$REV"

WMS_ON_HAND=$(sql "select on_hand from wms.stock_balances where item_id='$ITEM_ID' limit 1;")
[ "$(printf '%.0f' "${WMS_ON_HAND:-0}")" = "90" ] && ok "WMS 잔여재고 90 EA" || ng "WMS 잔여재고" "실제=$WMS_ON_HAND"

printf '\n=== 결과 ===\n  PASS %s · FAIL %s\n' "$PASS" "$FAIL"
[ "$FAIL" = 0 ] && echo "  ERP-WMS Order-to-Cash 실제 HTTP 관통 성공" || echo "  실패 항목을 확인한다"
exit "$FAIL"
