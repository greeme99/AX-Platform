#!/usr/bin/env bash
set -euo pipefail

# AX-ERP (Rust) Phase 2 Full Regression E2E Gate
# Covers: Keycloak RS256 JWT (aud=ax-erp-api, sub), Production/MRP, Quality/SPC,
#         FI/CO double-entry JE + trial balance, Engineering/ECO + BOM tree,
#         SCM Demand Forecast/MAPE + S&OP, and internal event idempotency.
#
# Usage:
#   ./services/tests/e2e/phase2_e2e_smoke.sh
# Optional env:
#   ERP_URL=http://127.0.0.1:4020
#   KC_ISSUER=http://127.0.0.1:8081/realms/ax-enterprise
#   TOKEN=<existing Bearer JWT>  (if omitted, creates & deletes ephemeral Keycloak user)
#   INTERNAL_EVENT_SECRET=<secret> (if omitted, reads from running ax-erp-api process)
#   PG_CONTAINER=ax-postgres
#   KC_CONTAINER=ax-keycloak

ERP_URL="${ERP_URL:-http://127.0.0.1:4020}"
KC_ISSUER="${KC_ISSUER:-http://127.0.0.1:8081/realms/ax-enterprise}"
PG_CONTAINER="${PG_CONTAINER:-ax-postgres}"
KC_CONTAINER="${KC_CONTAINER:-ax-keycloak}"

python3 - <<'PY'
import base64, json, os, secrets, subprocess, urllib.error, urllib.parse, urllib.request, uuid

ERP_URL = os.environ.get("ERP_URL", "http://127.0.0.1:4020").rstrip("/")
KC_ISSUER = os.environ.get("KC_ISSUER", "http://127.0.0.1:8081/realms/ax-enterprise").rstrip("/")
PG_CONTAINER = os.environ.get("PG_CONTAINER", "ax-postgres")
KC_CONTAINER = os.environ.get("KC_CONTAINER", "ax-keycloak")
TAG = "P2GATE"

def read_erp_secret():
    env_sec = os.environ.get("INTERNAL_EVENT_SECRET")
    if env_sec is not None:
        return env_sec
    try:
        pid = subprocess.check_output(["pgrep", "-f", "ax-erp-api"]).decode().splitlines()[0].strip()
        for entry in open(f"/proc/{pid}/environ", "rb").read().split(b"\0"):
            if entry.startswith(b"INTERNAL_EVENT_SECRET="):
                return entry.split(b"=", 1)[1].decode()
    except Exception:
        pass
    return ""

SECRET = read_erp_secret()

def kcadm(cmd):
    full = (
        f'/opt/keycloak/bin/kcadm.sh config credentials --server http://127.0.0.1:8081 '
        f'--realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" >/dev/null && {cmd}'
    )
    return subprocess.check_output(["docker", "exec", KC_CONTAINER, "sh", "-c", full]).decode().strip()

def http_json(method, url, body=None, token=None, internal=False):
    hdrs = {}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        hdrs["Content-Type"] = "application/json"
    if token:
        hdrs["Authorization"] = f"Bearer {token}"
    if internal and SECRET:
        hdrs["X-Internal-Event-Secret"] = SECRET
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            raw = r.read().decode()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:300]

tmp_uid = None
item_id = str(uuid.uuid4())
comp_id = str(uuid.uuid4())
partner_id = str(uuid.uuid4())
evt_ids = [str(uuid.uuid4()) for _ in range(7)]
evt_mes, evt_qms, evt_sop, evt_partner, evt_bom, evt_wms, evt_crm = evt_ids

try:
    st, health = http_json("GET", f"{ERP_URL}/api/v1/health")
    assert st == 200 and health.get("status") == "ok", f"health failed: {st} {health}"
    print("PASS [1/8] Health 200")

    st, _ = http_json("GET", f"{ERP_URL}/api/v1/customers")
    assert st == 401, f"expected 401 without JWT, got {st}"
    print("PASS [2/8] Fail-closed auth 401")

    token = os.environ.get("TOKEN", "").strip()
    if not token:
        cli_id_val = os.environ.get("KC_CLI_ID", "ax-erp-cli")
        cli_secret = os.environ.get("KC_CLI_SECRET", "").strip()
        if not cli_secret:
            internal_id = kcadm(f'/opt/keycloak/bin/kcadm.sh get clients -r ax-enterprise -q clientId={cli_id_val} --fields id --format csv --noquotes')
            sec_json = kcadm(f'/opt/keycloak/bin/kcadm.sh get clients/{internal_id}/client-secret -r ax-enterprise')
            cli_secret = json.loads(sec_json)["value"]
        uname = f"erp-gate-{uuid.uuid4().hex[:8]}"
        pw = secrets.token_urlsafe(18)
        kcadm(f'/opt/keycloak/bin/kcadm.sh create users -r ax-enterprise -s username={uname} -s enabled=true -s email={uname}@example.local -s emailVerified=true -s firstName=Gate -s lastName=Test >/dev/null')
        tmp_uid = kcadm(f'/opt/keycloak/bin/kcadm.sh get users -r ax-enterprise -q username={uname} --fields id --format csv --noquotes')
        kcadm(f'/opt/keycloak/bin/kcadm.sh set-password -r ax-enterprise --userid {tmp_uid} --new-password "{pw}" --temporary=false >/dev/null')
        kcadm(f'/opt/keycloak/bin/kcadm.sh add-roles -r ax-enterprise --uusername {uname} --rolename platform:admin >/dev/null')
        data = urllib.parse.urlencode({"grant_type": "password", "client_id": cli_id_val, "client_secret": cli_secret, "username": uname, "password": pw}).encode()
        req = urllib.request.Request(f"{KC_ISSUER}/protocol/openid-connect/token", data=data, headers={"Content-Type": "application/x-www-form-urlencoded"})
        with urllib.request.urlopen(req, timeout=8) as r:
            token = json.loads(r.read().decode())["access_token"]

    pb64 = token.split(".")[1]
    pb64 += "=" * (-len(pb64) % 4)
    claims = json.loads(base64.urlsafe_b64decode(pb64).decode())
    aud = claims.get("aud")
    aud_list = aud if isinstance(aud, list) else ([aud] if aud else [])
    assert "ax-erp-api" in aud_list and claims.get("sub"), f"JWT missing aud/sub: {claims.get('aud')}"
    print("PASS [3/8] Keycloak RS256 JWT (aud=ax-erp-api, sub present)")

    # Production / MRP + MES completion idempotency
    st, _ = http_json("POST", f"{ERP_URL}/api/v1/production/bom", {"parentItemId": item_id, "componentItemId": comp_id, "qtyPer": "2", "uom": "EA"}, token=token)
    assert st == 201
    st, mo = http_json("POST", f"{ERP_URL}/api/v1/production-orders", {"itemId": item_id, "warehouseCode": f"WH-{TAG}", "companyCode": TAG, "plannedQty": "10", "uom": "EA"}, token=token)
    assert st == 201
    st, mo_rel = http_json("POST", f"{ERP_URL}/api/v1/production-orders/{mo['id']}/release", token=token)
    assert st == 200 and mo_rel["status"] == "RELEASED"
    st, _ = http_json("POST", f"{ERP_URL}/api/v1/production-orders/{mo['id']}/results", {"goodQty": "4", "scrapQty": "1"}, token=token)
    assert st == 201
    st, mrp = http_json("GET", f"{ERP_URL}/api/v1/production/mrp", token=token)
    assert st == 200 and any(r["componentItemId"] == comp_id and float(r["shortageQty"]) == 12.0 for r in mrp)
    mes_env = {"id": evt_mes, "type": "mes.completion", "source": "urn:ax:mes", "time": "2026-12-26T08:40:00Z", "data": {"orderNo": mo_rel["orderNo"], "goodQty": "6", "scrapQty": "0"}}
    st1, r1 = http_json("POST", f"{ERP_URL}/api/v1/internal/events/mes-completion", mes_env, internal=True)
    st2, r2 = http_json("POST", f"{ERP_URL}/api/v1/internal/events/mes-completion", mes_env, internal=True)
    assert st1 == 200 and r1["applied"] is True and r1["reviewStatus"] == "MATCHED" and st2 == 200 and r2["applied"] is False
    print("PASS [4/8] Production / MRP / MES idempotency")

    # Quality / SPC + QMS completion
    st, _ = http_json("POST", f"{ERP_URL}/api/v1/quality/standards", {"itemId": item_id, "inspectionType": "OQC", "characteristic": "Width", "lsl": "9.4", "usl": "10.6", "targetValue": "10.0"}, token=token)
    assert st == 201
    st, _ = http_json("POST", f"{ERP_URL}/api/v1/quality/inspections", {"itemId": item_id, "inspectionType": "OQC", "measuredValue": "10.0", "verdict": "PASS"}, token=token)
    assert st == 201
    st, qr = http_json("POST", f"{ERP_URL}/api/v1/internal/events/qms-inspection-completed", {"id": evt_qms, "type": "qms.inspection.completed", "source": "urn:ax:qms", "time": "2026-12-26T08:40:00Z", "data": {"itemId": item_id, "inspectionType": "OQC", "measuredValue": "10.2", "verdict": "PASS"}}, internal=True)
    assert st == 200 and qr["applied"] is True
    st, spc = http_json("GET", f"{ERP_URL}/api/v1/quality/spc/{item_id}", token=token)
    assert st == 200 and spc["sampleCount"] == 2 and spc["cp"] > 1.0 and spc["cpk"] > 1.0
    print("PASS [5/8] Quality / SPC / QMS event")

    # FI/CO double-entry JE + trial balance
    st, je = http_json("POST", f"{ERP_URL}/api/v1/finance/journal-entries", {"companyCode": TAG, "description": TAG, "lines": [{"accountCode": "1100", "debit": "500", "credit": "0"}, {"accountCode": "4100", "debit": "0", "credit": "500"}]}, token=token)
    assert st == 201
    st, tb = http_json("GET", f"{ERP_URL}/api/v1/finance/trial-balance", token=token)
    assert st == 200 and len(tb) >= 7
    print("PASS [6/8] FI/CO double-entry JE + trial balance")

    # Engineering ECO -> BOM tree + SCM Forecast/MAPE/S&OP + scm-sop-approved
    st, eco = http_json("POST", f"{ERP_URL}/api/v1/engineering/eco", {"itemId": item_id, "componentItemId": comp_id, "changeType": "UPDATE", "newQtyPer": "3", "reason": TAG}, token=token)
    assert st == 201
    st, eco_ok = http_json("POST", f"{ERP_URL}/api/v1/engineering/eco/{eco['id']}/approve", token=token)
    assert st == 200 and eco_ok["status"] == "APPROVED"
    st, tree = http_json("GET", f"{ERP_URL}/api/v1/engineering/bom-tree/{item_id}", token=token)
    assert st == 200 and float(tree[0]["qtyPer"]) == 3.0
    st, _ = http_json("POST", f"{ERP_URL}/api/v1/scm/demand-forecasts", {"itemId": item_id, "companyCode": TAG, "periodKey": "2026-12", "forecastQty": "90", "actualQty": "100"}, token=token)
    assert st == 201
    sop_env = {"id": evt_sop, "type": "com.ax.scm.sop.approved.v1", "source": "urn:ax:scm", "time": "2026-12-26T08:40:00Z", "data": {"companyCode": TAG, "items": [{"itemId": item_id, "periodKey": "2027-01", "forecastQty": "50"}]}}
    st1, s1 = http_json("POST", f"{ERP_URL}/api/v1/internal/events/scm-sop-approved", sop_env, internal=True)
    st2, s2 = http_json("POST", f"{ERP_URL}/api/v1/internal/events/scm-sop-approved", sop_env, internal=True)
    assert st1 == 200 and s1["applied"] is True and s1["insertedCount"] == 1 and st2 == 200 and s2["applied"] is False
    st, sop = http_json("GET", f"{ERP_URL}/api/v1/scm/sop", token=token)
    assert st == 200 and any(r["itemId"] == item_id and float(r["gapQty"]) == 136.0 for r in sop)
    print("PASS [7/8] Engineering ECO / BOM tree / SCM S&OP + idempotency")

    # Master sync: Partner BOTH, BOM Released, WMS Stock Adjusted, CRM Handoff
    st, pr = http_json("POST", f"{ERP_URL}/api/v1/internal/events/mdm-partner-upserted", {"id": evt_partner, "type": "mdm.partner.upserted", "source": "urn:ax:mdm", "time": "2026-12-26T08:40:00Z", "data": {"id": partner_id, "partnerCode": f"{TAG}-BOTH", "partnerName": TAG, "partnerType": "BOTH", "companyCode": TAG}}, internal=True)
    assert st == 200 and pr["applied"] is True
    st, br = http_json("POST", f"{ERP_URL}/api/v1/internal/events/mdm-bom-released", {"id": evt_bom, "type": "mdm.bom.released", "source": "urn:ax:mdm", "time": "2026-12-26T08:40:00Z", "data": {"parentItemId": item_id, "components": [{"componentItemId": comp_id, "qtyPer": "4", "uom": "EA"}]}}, internal=True)
    assert st == 200 and br["applied"] is True
    st, wr = http_json("POST", f"{ERP_URL}/api/v1/internal/events/wms-stock-adjusted", {"id": evt_wms, "type": "wms.stock.adjusted", "source": "urn:ax:wms", "time": "2026-12-26T08:40:00Z", "data": {"warehouseCode": f"WH-{TAG}", "itemId": item_id, "companyCode": TAG, "qtyDelta": "6"}}, internal=True)
    assert st == 200 and wr["applied"] is True
    st, cr = http_json("POST", f"{ERP_URL}/api/v1/internal/events/crm-erp-handoff-requested", {"id": evt_crm, "type": "crm.erp-handoff.requested", "source": "urn:ax:crm", "time": "2026-12-26T08:40:00Z", "data": {"correlationId": TAG}}, internal=True)
    assert st == 202 and cr["applied"] is True
    print("PASS [8/9] Master sync (Partner BOTH / BOM / WMS Adjust / CRM Handoff)")

    # MVP Dashboards, Trends & Copilot
    for dpath in [
        "/api/v1/dashboard/executive",
        "/api/v1/dashboard/scm-control-tower",
        "/api/v1/dashboard/production-control-tower",
        "/api/v1/dashboard/inventory",
        "/api/v1/dashboard/trends",
        "/api/v1/copilot/briefing",
    ]:
        st, body = http_json("GET", f"{ERP_URL}{dpath}", token=token)
        assert st == 200 and isinstance(body, dict), f"MVP GET failed: {dpath} -> {st}"
    st, ans = http_json("POST", f"{ERP_URL}/api/v1/copilot/ask", {"question": "매출 현황 알려줘"}, token=token)
    assert st == 200 and ans.get("intent") == "SALES" and ans.get("answer"), f"Copilot ask failed: {st} {ans}"
    print("PASS [9/10] MVP Dashboards / Trends / Copilot (briefing + ask)")

    # Pilot alerts, KPI & Enterprise Phase 1 routes
    for ppath in [
        "/api/v1/pilot/alerts",
        "/api/v1/pilot/kpi",
        "/api/v1/sales-quotes",
        "/api/v1/sales-returns",
        "/api/v1/purchase-requests",
        "/api/v1/vendor-evaluations",
        "/api/v1/approvals",
        "/api/v1/trace/udi",
        "/api/v1/finance/exchange-rates",
        "/api/v1/sales/price-policies",
        "/api/v1/costing/runs",
        "/api/v1/finance/vat-summary",
        "/api/v1/if-monitor/outbox",
        "/api/v1/if-monitor/inbox",
        "/api/v1/mdm/snapshot",
    ]:
        st, body = http_json("GET", f"{ERP_URL}{ppath}", token=token)
        assert st == 200, f"Pilot/Enterprise GET failed: {ppath} -> {st}"
    print("PASS [10/10] Pilot alerts / KPI / Enterprise / Sprint 1-5 routes")
    print("FULL AX-ERP E2E GATE: ALL 10/10 CHECKS PASSED")
finally:
    evt_list = ",".join(f"'{e}'" for e in evt_ids)
    sql = f"""
    DELETE FROM erp.demand_forecasts WHERE company_code = '{TAG}';
    DELETE FROM erp.eco_requests WHERE item_id = '{item_id}';
    DELETE FROM erp.bom_items WHERE parent_item_id = '{item_id}';
    DELETE FROM erp.journal_entries WHERE company_code = '{TAG}';
    DELETE FROM erp.quality_inspections WHERE item_id = '{item_id}';
    DELETE FROM erp.inspection_standards WHERE item_id = '{item_id}';
    DELETE FROM erp.mes_completion_inbox WHERE event_id = '{evt_mes}';
    DELETE FROM erp.production_orders WHERE company_code = '{TAG}';
    DELETE FROM erp.lot_consumptions WHERE lot_id IN (SELECT id FROM erp.lots WHERE warehouse_code = 'WH-{TAG}');
    DELETE FROM erp.lots WHERE warehouse_code = 'WH-{TAG}';
    DELETE FROM erp.inventory_tx WHERE warehouse_code = 'WH-{TAG}';
    DELETE FROM erp.inventory WHERE warehouse_code = 'WH-{TAG}';
    DELETE FROM erp.customers WHERE customer_code = '{TAG}-BOTH';
    DELETE FROM erp.vendors WHERE vendor_code = '{TAG}-BOTH';
    DELETE FROM erp.inbox_events WHERE event_id IN ({evt_list});
    DELETE FROM erp.outbox WHERE payload->>'companyCode' = '{TAG}' OR payload->>'eventId' IN ({evt_list}) OR payload->>'itemId' = '{item_id}';
    """
    subprocess.run(["docker", "exec", PG_CONTAINER, "sh", "-c", f'psql -U "$POSTGRES_USER" -d axedp -v ON_ERROR_STOP=1 -c "{sql}" >/dev/null'], check=False)
    if tmp_uid:
        kcadm(f'/opt/keycloak/bin/kcadm.sh delete users/{tmp_uid} -r ax-enterprise >/dev/null')
    print("Cleanup complete.")
PY