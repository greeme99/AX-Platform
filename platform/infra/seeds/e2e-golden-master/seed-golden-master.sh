#!/usr/bin/env bash
# E2E 무우회 관통용 Golden Master Seed CLI — 오직 SSOT API만 호출해 기준정보를 적재한다(ADR-022 P-B5 · ADR-025 S-5).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLATFORM_DIR="$(cd "$SCRIPT_DIR/../../.." && pwd)"
if [ -f "$PLATFORM_DIR/.env.dev" ]; then
  set -a
  # CRLF 제거 후 안전 로드
  source <(tr -d '\r' < "$PLATFORM_DIR/.env.dev")
  set +a
fi

SEED_FILE="${SEED_FILE:-$SCRIPT_DIR/golden-master.json}"
MDM_URL="${MDM_URL:-http://127.0.0.1:4010/api/v1}"
KEYCLOAK_URL="${KEYCLOAK_TOKEN_URL:-http://localhost:8081/realms/ax-enterprise/protocol/openid-connect/token}"

has_company_claim() {
  python3 - "$1" "${EXPECTED_COMPANY:-AX}" <<'CHK'
import base64, json, sys
try:
    p = sys.argv[1].split(".")[1]
    p += "=" * (-len(p) % 4)
    c = json.loads(base64.urlsafe_b64decode(p))
    ok = isinstance(c.get("sub"), str) and bool(c["sub"]) and c.get("company_code") == sys.argv[2]
    sys.exit(0 if ok else 1)
except Exception:
    sys.exit(1)
CHK
}

fetch_token() {
  local resp tok kc_base admin_tok uid client_id
  kc_base="${KEYCLOAK_BASE:-http://localhost:8081}"
  client_id="ax-e2e-cli"

  # 1) ax-e2e-cli로 즉시 시도 (company_code 클레임이 있는 dev.admin 우선)
  for pair in "${AX_DEV_USER:-dev.admin}:${AX_DEV_PASSWORD:?Set AX_DEV_PASSWORD}" "${AX_DEV_USER:-}:${AX_DEV_PASSWORD:-}"; do
    local u="${pair%%:*}" p="${pair#*:}"
    [ -z "$u" ] && continue
    resp="$(curl -sS -X POST "$KEYCLOAK_URL" \
      -d "grant_type=password" -d "client_id=$client_id" \
      -d "scope=openid profile email ax-claims" \
      -d "username=$u" -d "password=$p")"
    tok="$(printf '%s' "$resp" | python3 -c "import sys,json; print(json.load(sys.stdin).get('access_token',''))" 2>/dev/null || true)"
    if [ -n "$tok" ] && has_company_claim "$tok"; then echo "$tok"; return 0; fi
  done

  # 2) 최초 1회: Keycloak Admin API로 ax-e2e-cli·ax-claims·dev.admin 보정
  admin_tok=""
  for apair in "admin:admin" "${KEYCLOAK_ADMIN:-}:${KEYCLOAK_ADMIN_PASSWORD:-}"; do
    local au="${apair%%:*}" ap="${apair#*:}"
    [ -z "$au" ] && continue
    admin_tok="$(curl -sS -X POST "$kc_base/realms/master/protocol/openid-connect/token" \
      -d "grant_type=password" -d "client_id=admin-cli" \
      -d "username=$au" -d "password=$ap" | python3 -c "import sys,json; print(json.load(sys.stdin).get('access_token',''))" 2>/dev/null || true)"
    [ -n "$admin_tok" ] && break
  done

  if [ -n "$admin_tok" ]; then
    python3 - "$kc_base" "$admin_tok" <<'FIX_MAPPER'
import json, sys, urllib.request
kc, tok = sys.argv[1], sys.argv[2]
hdr = {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}
scopes = json.loads(urllib.request.urlopen(urllib.request.Request(f"{kc}/admin/realms/ax-enterprise/client-scopes", headers=hdr)).read())
ax_scope = next((s for s in scopes if s.get("name") == "ax-claims"), None)
if ax_scope:
    sid = ax_scope["id"]
    mappers = json.loads(urllib.request.urlopen(urllib.request.Request(f"{kc}/admin/realms/ax-enterprise/client-scopes/{sid}/protocol-mappers/models", headers=hdr)).read())
    for m in mappers:
        if m.get("name") == "plant_codes" and m.get("config", {}).get("jsonType.label") == "JSON":
            m["config"]["jsonType.label"] = "String"
            req = urllib.request.Request(f"{kc}/admin/realms/ax-enterprise/client-scopes/{sid}/protocol-mappers/models/{m['id']}", data=json.dumps(m).encode(), headers=hdr, method="PUT")
            urllib.request.urlopen(req).read()
    # ax-e2e-cli에 ax-claims·basic 기본 스코프 및 sub 매퍼 강제 연결 (Keycloak 26)
    clients = json.loads(urllib.request.urlopen(urllib.request.Request(f"{kc}/admin/realms/ax-enterprise/clients?clientId=ax-e2e-cli", headers=hdr)).read())
    if clients:
        cid = clients[0]["id"]
        for sname in ("ax-claims", "basic"):
            sc = next((s for s in scopes if s.get("name") == sname), None)
            if sc:
                try:
                    req = urllib.request.Request(f"{kc}/admin/realms/ax-enterprise/clients/{cid}/default-client-scopes/{sc['id']}", data=b"", headers=hdr, method="PUT")
                    urllib.request.urlopen(req).read()
                except Exception:
                    pass
        # realm export에 basic 스코프가 없는 경우 클라이언트에 oidc-sub-mapper 직접 추가
        cmappers = json.loads(urllib.request.urlopen(urllib.request.Request(f"{kc}/admin/realms/ax-enterprise/clients/{cid}/protocol-mappers/models", headers=hdr)).read())
        if not any(m.get("protocolMapper") == "oidc-sub-mapper" for m in cmappers):
            sub_mapper = {
                "name": "sub",
                "protocol": "openid-connect",
                "protocolMapper": "oidc-sub-mapper",
                "config": {"access.token.claim": "true", "id.token.claim": "true", "userinfo.token.claim": "true"},
            }
            req = urllib.request.Request(f"{kc}/admin/realms/ax-enterprise/clients/{cid}/protocol-mappers/models", data=json.dumps(sub_mapper).encode(), headers=hdr, method="POST")
            urllib.request.urlopen(req).read()
FIX_MAPPER
    # ax-e2e-cli 멱등 생성 (201 또는 409)
    curl -sS -o /dev/null -X POST -H "Authorization: Bearer $admin_tok" -H "Content-Type: application/json" \
      "$kc_base/admin/realms/ax-enterprise/clients" \
      -d '{"clientId":"ax-e2e-cli","enabled":true,"publicClient":true,"standardFlowEnabled":false,"directAccessGrantsEnabled":true,"protocol":"openid-connect","defaultClientScopes":["ax-claims","profile","email","roles"]}'
    uid="$(curl -sS -H "Authorization: Bearer $admin_tok" "$kc_base/admin/realms/ax-enterprise/users?username=dev.admin" \
      | python3 -c "import sys,json; a=json.load(sys.stdin); print(a[0]['id'] if a else '')" 2>/dev/null || true)"
    if [ -n "$uid" ]; then
      # dev.admin의 company_code 속성을 Golden Master 표준(AX)으로 일치
      python3 - "$kc_base" "$admin_tok" "$uid" "${EXPECTED_COMPANY:-AX}" <<'FIX_USER'
import json, sys, urllib.request
kc, tok, uid, company = sys.argv[1:5]
hdr = {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}
u = json.loads(urllib.request.urlopen(urllib.request.Request(f"{kc}/admin/realms/ax-enterprise/users/{uid}", headers=hdr)).read())
attrs = u.get("attributes") or {}
if attrs.get("company_code") != [company]:
    attrs["company_code"] = [company]
    u["attributes"] = attrs
    req = urllib.request.Request(f"{kc}/admin/realms/ax-enterprise/users/{uid}", data=json.dumps(u).encode(), headers=hdr, method="PUT")
    urllib.request.urlopen(req).read()
FIX_USER
      curl -sS -o /dev/null -X PUT -H "Authorization: Bearer $admin_tok" -H "Content-Type: application/json" \
        "$kc_base/admin/realms/ax-enterprise/users/$uid/reset-password" \
        -d "{\"type\":\"password\",\"value\":\"${AX_DEV_PASSWORD:?Set AX_DEV_PASSWORD}\",\"temporary\":false}"
    fi
    resp="$(curl -sS -X POST "$KEYCLOAK_URL" \
      -d "grant_type=password" -d "client_id=$client_id" \
      -d "scope=openid profile email ax-claims" \
      -d "username=${AX_DEV_USER:-dev.admin}" -d "password=${AX_DEV_PASSWORD}")"
    tok="$(printf '%s' "$resp" | python3 -c "import sys,json; print(json.load(sys.stdin).get('access_token',''))" 2>/dev/null || true)"
    if [ -n "$tok" ] && has_company_claim "$tok"; then echo "$tok"; return 0; fi
  fi

  echo "[ERROR] Keycloak 토큰 발급 실패(company_code 클레임 누락 포함). 마지막 응답: $resp" >&2
  return 1
}

if [ -z "${ACCESS_TOKEN:-}" ]; then
  echo "=== [1/4] Keycloak 토큰 발급 (ax-platform-web / ax-mes-api) ==="
  ACCESS_TOKEN="$(fetch_token)"
fi

AUTH_HEADER="Authorization: Bearer $ACCESS_TOKEN"

echo "=== [2/4] MDM 품목 3종 적재 ($MDM_URL/items) ==="
python3 - "$SEED_FILE" "$MDM_URL" "$ACCESS_TOKEN" <<'PY'
import json, sys, urllib.request, urllib.error

seed_path, mdm_url, token = sys.argv[1], sys.argv[2], sys.argv[3]
seed = json.load(open(seed_path, encoding="utf-8"))
company = seed["companyCode"]
plant = seed["plantCode"]

def call(method, path, body=None, idem_key=None):
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    if idem_key:
        headers["Idempotency-Key"] = idem_key
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(f"{mdm_url}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8")
        return e.code, raw

import time
# 조직 마스터(회사·사업장) SSOT=MDM (MASTER_DATA_STANDARD v1 결정 1). PUT 멱등 Upsert → com.ax.mdm.org.updated.v1
status, res = call("PUT", f"/org/companies/{company}", {"companyName": seed.get("companyName", company)}, idem_key=f"golden-org-company-{company}-{int(time.time())}")
print(f"  [{'OK' if status in (200, 201) else 'FAIL'}] org company {company} (HTTP {status})")
plants_list = seed.get("plants") or [{"plantCode": plant, "plantName": seed.get("plantName", plant)}]
for pl in plants_list:
    p_code = pl["plantCode"]
    p_name = pl.get("plantName", p_code)
    status, res = call("PUT", f"/org/companies/{company}/plants/{p_code}", {"plantName": p_name}, idem_key=f"golden-org-plant-{company}-{p_code}-{int(time.time())}")
    print(f"  [{'OK' if status in (200, 201) else 'FAIL'}] org plant {company}/{p_code} (HTTP {status})")

item_ids = {}
for item in seed["items"]:
    payload = {**item, "companyCode": company, "plantCode": plant}
    status, res = call("POST", "/items", payload, idem_key=f"golden-item-{item['itemCode']}")
    if status in (200, 201):
        item_ids[item["itemCode"]] = res["id"]
        print(f"  [OK] item {item['itemCode']} -> {res['id']}")
    elif status == 409:
        _, listed = call("GET", f"/items?q={item['itemCode']}")
        found = next((x for x in listed.get("items", []) if x["itemCode"] == item["itemCode"]), None)
        if not found:
            raise SystemExit(f"409 conflict but item not found: {item['itemCode']}")
        item_ids[item["itemCode"]] = found["id"]
        print(f"  [EXISTS] item {item['itemCode']} -> {found['id']}")
    else:
        raise SystemExit(f"item seed failed ({status}): {res}")
    # MDM D9: 신규 품목은 DRAFT로 생성되므로 ACTIVE 승격(PATCH)해 전 모듈 및 Redis Streams로 최신 상태 전파
    iid = item_ids[item["itemCode"]]
    import time
    p_status, p_res = call("PATCH", f"/items/{iid}", {"status": "ACTIVE"}, idem_key=f"golden-item-act-{item['itemCode']}-{int(time.time())}")
    if p_status in (200, 201):
        print(f"  [ACTIVE] item {item['itemCode']} -> ACTIVE")

print("=== [3/4] MDM 거래처 2종 적재 ===")
for partner in seed["partners"]:
    payload = {**partner, "companyCode": company}
    status, res = call("POST", "/partners", payload, idem_key=f"golden-partner-{partner['partnerCode']}")
    pid = None
    if status in (200, 201):
        pid = res["id"]
        print(f"  [OK] partner {partner['partnerCode']} -> {pid}")
    elif status == 409:
        _, listed = call("GET", f"/partners?q={partner['partnerCode']}")
        found = next((x for x in listed.get("items", []) if x["partnerCode"] == partner["partnerCode"]), None)
        pid = found["id"] if found else None
        print(f"  [EXISTS] partner {partner['partnerCode']} -> {pid}")
    else:
        raise SystemExit(f"partner seed failed ({status}): {res}")
    if pid:
        p_status, _ = call("PATCH", f"/partners/{pid}", {"status": "ACTIVE"}, idem_key=f"golden-partner-act-{partner['partnerCode']}-{int(time.time())}")
        if p_status in (200, 201):
            print(f"  [ACTIVE] partner {partner['partnerCode']} -> ACTIVE")

print("=== [4/4] MDM EBOM 생성 및 Release ===")
boms_list = seed.get("boms") or ([seed["bom"]] if seed.get("bom") else [])
for bom in boms_list:
    parent_id = item_ids[bom["parentItemCode"]]
    bom_payload = {
        "version": bom["version"],
        "effectiveFrom": bom["effectiveFrom"],
        "lines": [
            {
                "sequence": l["sequence"],
                "componentItemId": item_ids[l["componentItemCode"]],
                "quantity": l["quantity"],
                "scrapRate": l["scrapRate"],
            }
            for l in bom["lines"]
        ],
    }
    status, res = call("POST", f"/items/{parent_id}/boms", bom_payload, idem_key=f"golden-bom-{bom['parentItemCode']}-v{bom['version']}")
    if status in (200, 201):
        bom_id = res["id"]
        r_status, r_res = call("POST", f"/boms/{bom_id}/release", {}, idem_key=f"golden-bom-rel-{bom_id}")
        print(f"  [OK] bom released {bom['parentItemCode']} v{bom['version']} -> {bom_id} (HTTP {r_status})")
    elif status == 409:
        print(f"  [EXISTS] bom {bom['parentItemCode']} v{bom['version']}")
    else:
        raise SystemExit(f"bom seed failed ({status}): {res}")
PY

echo "=== [5/5] Phase 2 창고(WMS→ERP)·공정자원(MES→FPnMRP)·작업자(HRP→MES) 동기화 ==="
INTERNAL_SECRET="${INTERNAL_EVENT_SECRET:-ax-internal-dev-secret}"
python3 - "$SEED_FILE" "$INTERNAL_SECRET" <<'PY2'
import json, sys, urllib.request, urllib.error, uuid
from datetime import datetime, timezone

seed_path, secret = sys.argv[1], sys.argv[2]
seed = json.load(open(seed_path, encoding="utf-8"))
company = seed["companyCode"]
plant = seed["plantCode"]
now = datetime.now(timezone.utc).isoformat()

def post_event(url, event_type, source, data):
    ev = {
        "specversion": "1.0",
        "id": str(uuid.uuid4()),
        "source": source,
        "type": event_type,
        "time": now,
        "datacontenttype": "application/json",
        "data": data,
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(ev).encode("utf-8"),
        headers={"Content-Type": "application/json", "X-Internal-Event-Secret": secret},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            print(f"  [OK] {event_type} -> {url} (HTTP {r.status})")
    except Exception as e:
        print(f"  [WARN] {event_type} -> {url}: {e}")

for wh in seed.get("warehouses", []):
    # 1) WMS SSOT 창고·로케이션 생성 (dual 모드, 멱등)
    wh_req = urllib.request.Request(
        "http://127.0.0.1:4030/api/v1/warehouses",
        data=json.dumps({"warehouseCode": wh["code"], "warehouseName": wh["name"], "companyCode": company}).encode("utf-8"),
        headers={"Content-Type": "application/json", "Idempotency-Key": f"golden-wh-{company}-{wh['code']}"},
        method="POST",
    )
    wh_uuid = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"ax-wms-{company}-{wh['code']}"))
    try:
        with urllib.request.urlopen(wh_req, timeout=8) as r:
            created_wh = json.loads(r.read().decode("utf-8"))
            if isinstance(created_wh, dict) and created_wh.get("id"):
                wh_uuid = created_wh["id"]
            print(f"  [OK] WMS warehouse {wh['code']} -> {wh_uuid}")
    except urllib.error.HTTPError as e:
        if e.code == 409:
            print(f"  [EXISTS] WMS warehouse {wh['code']}")
        else:
            print(f"  [WARN] WMS warehouse {wh['code']}: HTTP {e.code}")

    if wh.get("locationCode"):
        loc_req = urllib.request.Request(
            "http://127.0.0.1:4030/api/v1/locations",
            data=json.dumps({"warehouseCode": wh["code"], "locationCode": wh["locationCode"], "locationType": "STORAGE"}).encode("utf-8"),
            headers={"Content-Type": "application/json", "Idempotency-Key": f"golden-loc-{company}-{wh['locationCode']}"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(loc_req, timeout=8) as r:
                print(f"  [OK] WMS location {wh['locationCode']}")
        except urllib.error.HTTPError as e:
            if e.code != 409:
                print(f"  [WARN] WMS location {wh['locationCode']}: HTTP {e.code}")

    payload = {
        "id": wh_uuid,
        "companyCode": company,
        "warehouseCode": wh["code"],
        "warehouseName": wh["name"],
        "status": "ACTIVE",
        "syncedAt": now,
    }
    post_event("http://127.0.0.1:4020/api/v1/internal/events/wms-warehouse-synced", "com.ax.wms.warehouse.synced.v1", "/domains/wms", payload)
    post_event("http://127.0.0.1:8000/api/v1/internal/events/wms-warehouse-synced", "com.ax.wms.warehouse.synced.v1", "/domains/wms", payload)

for wc in seed.get("workCenters", []):
    payload = {
        "companyCode": company,
        "plantCode": plant,
        "workCenterCode": wc["code"],
        "workCenterName": wc["name"],
        "weeklyCapacity": 5000,
        "dailyCapacity": 1000,
        "isActive": True,
        "machines": [{"machineCode": wc["machineCode"], "name": f"{wc['name']} 설비", "isActive": True}],
        "syncedAt": now,
    }
    post_event("http://127.0.0.1:3006/api/internal/events/mes-resource-synced", "com.ax.mes.resource.synced.v1", "/domains/mes", payload)
PY2

echo "=== [5b] HRP(:4130) 부서·사원 SSOT 적재 → publish-sync Fan-Out (AMP·MES) ==="
python3 - "$SEED_FILE" "${HRP_URL:-http://127.0.0.1:4130/api/v1/hrp}" "$ACCESS_TOKEN" <<'PY3'
import json, sys, urllib.request, urllib.error

seed_path, hrp_url, token = sys.argv[1], sys.argv[2], sys.argv[3]
seed = json.load(open(seed_path, encoding="utf-8"))

def call(method, path, body=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(f"{hrp_url}{path}", data=data, method=method,
                                 headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")[:200]

for dept in seed.get("departments", []):
    st, _ = call("PUT", f"/departments/{dept['deptCode']}", {"deptName": dept["deptName"], "deptLevel": dept.get("deptLevel", 1)})
    print(f"  [{'OK' if st == 200 else 'FAIL'}] HRP dept {dept['deptCode']} (HTTP {st})")

for emp in seed.get("employees", []):
    st, res = call("POST", "/employees", {
        "empNo": emp["empNo"], "name": emp["name"], "deptCode": emp["deptCode"],
        "positionTitle": emp.get("positionTitle", "사원"),
        "email": emp.get("email", f"{emp['empNo'].lower()}@ax-e2e.example"),
        "hireDate": emp.get("hireDate", "2026-01-01"),
    })
    tag = "OK" if st == 201 else ("EXISTS" if st == 409 else "FAIL")
    print(f"  [{tag}] HRP employee {emp['empNo']} (HTTP {st})")

st, res = call("POST", "/events/publish-sync")
print(f"  [{'OK' if st == 200 and isinstance(res, dict) and res.get('success') else 'FAIL'}] HRP publish-sync (HTTP {st}) {res if isinstance(res, dict) else ''}")
PY3

echo "=== [5c] QMS(:4070) 불량·검사특성 코드 SSOT 적재 → Outbox Fan-Out (MES) ==="
python3 - "$SEED_FILE" "${QMS_URL:-http://127.0.0.1:4070/api/v1}" "$ACCESS_TOKEN" <<'PYQ'
import json, sys, urllib.request, urllib.error

seed_path, qms_url, token = sys.argv[1], sys.argv[2], sys.argv[3]
seed = json.load(open(seed_path, encoding="utf-8"))
qms_cfg = seed.get("qms") or {}

def call(method, path, body, idem_key):
    req = urllib.request.Request(
        f"{qms_url}{path}",
        data=json.dumps(body).encode("utf-8"),
        method=method,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Idempotency-Key": idem_key,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, r.read().decode("utf-8")[:200]
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")[:200]

for d in qms_cfg.get("defectCodes", []):
    st, msg = call("PUT", f"/quality-codes/defects/{d['defectCode']}", {
        "defectName": d["defectName"],
        "category": d.get("category", "PROCESS"),
        "severity": d.get("severity", "MAJOR"),
        "status": d.get("status", "ACTIVE"),
    }, f"seed-qms-defect-{d['defectCode']}")
    print(f"  [{'OK' if st in (200, 201) else 'FAIL'}] QMS defect {d['defectCode']} (HTTP {st})")

for c in qms_cfg.get("characteristicCodes", []):
    st, msg = call("PUT", f"/quality-codes/characteristics/{c['characteristicCode']}", {
        "characteristicName": c["characteristicName"],
        "unit": c.get("unit", "EA"),
        "dataType": c.get("dataType", "NUMERIC"),
        "status": c.get("status", "ACTIVE"),
    }, f"seed-qms-char-{c['characteristicCode']}")
    print(f"  [{'OK' if st in (200, 201) else 'FAIL'}] QMS characteristic {c['characteristicCode']} (HTTP {st})")
PYQ

echo "=== Fan-Out Relay 전파 대기 (5초) ==="
sleep 5

echo "=== [6/6] AX-CRM(:4060) 고객 Projection 확인 및 기본 Contact 시딩 ==="
CRM_URL="${CRM_URL:-http://127.0.0.1:4060/api/v1}"
ERP_URL="${ERP_URL:-http://127.0.0.1:4020/api/v1}"
python3 - "$SEED_FILE" "$CRM_URL" "$ERP_URL" "$ACCESS_TOKEN" "$INTERNAL_SECRET" <<'PY3'
import json, sys, urllib.request, urllib.error, uuid
from datetime import datetime, timezone

seed_path, crm_url, erp_url, token, secret = sys.argv[1:6]
seed = json.load(open(seed_path, encoding="utf-8"))
company = seed["companyCode"]
now = datetime.now(timezone.utc).isoformat()

def call(url, method="GET", body=None, headers=None):
    hdr = {"Content-Type": "application/json", **(headers or {})}
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, headers=hdr, method=method)
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            raw = r.read().decode("utf-8")
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", errors="replace")
    except Exception as e:
        return 0, str(e)

h_status, _ = call(f"{crm_url}/health")
if h_status != 200:
    print(f"  [SKIP] AX-CRM({crm_url}) 미기동 (status={h_status})")
    sys.exit(0)

auth_hdr = {"Authorization": f"Bearer {token}"}
# ERP에서 거래처(CUSTOMER) 실제 UUID 조회 후 CRM Projection 보정 + 기본 Contact 시딩
cust_map = {}
c_status, c_res = call(f"{erp_url}/customers", headers=auth_hdr)
if c_status == 200:
    rows = c_res if isinstance(c_res, list) else c_res.get("items", c_res.get("data", []))
    for row in rows:
        code = row.get("customerCode")
        cid = row.get("id")
        if code and cid:
            cust_map[code] = row

for partner in seed.get("partners", []):
    roles = [r.get("role") for r in partner.get("roles", [])]
    if "CUSTOMER" not in roles:
        continue
    pcode = partner["partnerCode"]
    erp_row = cust_map.get(pcode)
    if not erp_row:
        print(f"  [WARN] ERP에서 고객 {pcode} 미발견 — CRM Account Projection 생략")
        continue
    ev = {
        "specversion": "1.0",
        "id": str(uuid.uuid4()),
        "source": "/domains/erp",
        "type": "com.ax.erp.customer.updated.v1",
        "time": now,
        "datacontenttype": "application/json",
        "data": {
            "id": erp_row["id"],
            "erpCustomerId": erp_row["id"],
            "customerCode": pcode,
            "customerName": erp_row.get("customerName", partner["partnerName"]),
            "companyCode": company,
            "status": erp_row.get("status", "ACTIVE"),
            "version": int(datetime.now(timezone.utc).timestamp()),
            "updatedAt": now,
        },
    }
    # 내부 이벤트는 릴레이와 동일하게 시크릿만 보낸다. Bearer가 붙으면 CRM이 JWT 경로(aud=ax-crm-web 검증)로 처리한다.
    st, res = call(f"{crm_url}/internal/events", "POST", ev, headers={"X-Internal-Event-Secret": secret})
    if st in (200, 201, 202):
        print(f"  [OK] CRM account_projection {pcode} -> {erp_row['id']} (HTTP {st})")
    else:
        print(f"  [WARN] CRM account_projection {pcode}: HTTP {st} {res}")

for ct in seed.get("crm", {}).get("defaultContacts", []):
    erp_row = cust_map.get(ct["customerCode"])
    if not erp_row:
        continue
    # 이메일 중복 확인 후 멱등 생성
    ls, lres = call(f"{crm_url}/contacts?erpCustomerId={erp_row['id']}", headers=auth_hdr)
    existing = []
    if ls == 200 and isinstance(lres, dict):
        existing = lres.get("items", lres.get("data", []))
    if any(x.get("email") == ct["email"] for x in existing):
        print(f"  [EXISTS] CRM contact {ct['email']} ({ct['customerCode']})")
        continue
    payload = {
        "erpCustomerId": erp_row["id"],
        "fullName": ct["fullName"],
        "email": ct["email"],
        "phone": ct.get("phone"),
        "preferredChannel": ct.get("preferredChannel", "EMAIL"),
        "consentStatus": ct.get("consentStatus", "GRANTED"),
    }
    st, res = call(f"{crm_url}/contacts", "POST", payload, headers={**auth_hdr, "Idempotency-Key": f"golden-crm-contact-{company}-{ct['customerCode']}"})
    if st in (200, 201):
        print(f"  [OK] CRM contact {ct['fullName']} -> {ct['customerCode']}")
    else:
        print(f"  [WARN] CRM contact {ct['fullName']}: HTTP {st} {res}")
PY3
echo "[DONE] Golden Master Seed v1.1 완료. verify-master-sync.sh로 전 모듈 대사를 실행하세요."
