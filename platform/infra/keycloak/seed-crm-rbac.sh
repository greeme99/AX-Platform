#!/usr/bin/env bash
# AX-CRM Keycloak RBAC·클라이언트·범위 클레임(R1~R3) 멱등 시드 스크립트 (CRM-IMP-REQ-002 · CRM-EP-REQ-003).
set -euo pipefail

KC="${KEYCLOAK_BASE:-http://localhost:8081}"
REALM="${KEYCLOAK_REALM:-ax-enterprise}"
ADMIN="${KEYCLOAK_ADMIN:-admin}"
ADMIN_PW="${KEYCLOAK_ADMIN_PASSWORD:-admin}"
CRM_TEST_PW="${CRM_TEST_PASSWORD:-crmdev123!}"

# .env.dev가 있으면 관리자 자격증명 폴백 지원
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_DEV="$SCRIPT_DIR/../../.env.dev"
if [ -f "$ENV_DEV" ]; then
  set -a
  source <(tr -d '\r' < "$ENV_DEV")
  set +a
fi

fetch_admin_token() {
  for pair in "admin:admin" "${KEYCLOAK_ADMIN:-}:${KEYCLOAK_ADMIN_PASSWORD:-}"; do
    local u="${pair%%:*}" p="${pair#*:}"
    [ -z "$u" ] && continue
    local tok
    tok="$(curl -sS -X POST "$KC/realms/master/protocol/openid-connect/token" \
      -d client_id=admin-cli -d "username=$u" -d "password=$p" -d grant_type=password \
      | python3 -c "import sys,json; print(json.load(sys.stdin).get('access_token',''))" 2>/dev/null || true)"
    if [ -n "$tok" ]; then echo "$tok"; return 0; fi
  done
  return 1
}

TOKEN="$(fetch_admin_token)"
[ -n "${TOKEN:-}" ] || { echo "[ERROR] Keycloak 관리자 토큰 발급 실패" >&2; exit 1; }

python3 - "$KC" "$REALM" "$TOKEN" "$CRM_TEST_PW" <<'PY'
import json, sys, urllib.request, urllib.error

kc, realm, tok, test_pw = sys.argv[1:5]
base = f"{kc}/admin/realms/{realm}"
hdr = {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}

def api(method, path, body=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(f"{base}{path}", data=data, headers=hdr, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            raw = r.read().decode("utf-8")
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", errors="replace")

# 1) R3: ax-claims 스코프에 sales_org_codes, business_unit_codes 다중값 매퍼 멱등 추가
_, scopes = api("GET", "/client-scopes")
ax_claims = next((s for s in scopes if s.get("name") == "ax-claims"), None)
if not ax_claims:
    raise SystemExit("[ERROR] ax-claims client scope가 존재하지 않습니다")
scope_id = ax_claims["id"]
_, mappers = api("GET", f"/client-scopes/{scope_id}/protocol-mappers/models")
existing_mapper_names = {m.get("name") for m in (mappers or [])}

for claim in ("sales_org_codes", "business_unit_codes"):
    if claim in existing_mapper_names:
        print(f"  [EXISTS] ax-claims mapper: {claim}")
    else:
        st, res = api("POST", f"/client-scopes/{scope_id}/protocol-mappers/models", {
            "name": claim,
            "protocol": "openid-connect",
            "protocolMapper": "oidc-usermodel-attribute-mapper",
            "config": {
                "user.attribute": claim,
                "claim.name": claim,
                "jsonType.label": "String",
                "multivalued": "true",
                "access.token.claim": "true",
                "id.token.claim": "true",
                "userinfo.token.claim": "true",
            },
        })
        if st not in (200, 201, 204, 409):
            raise SystemExit(f"[ERROR] mapper {claim} 생성 실패: HTTP {st} {res}")
        print(f"  [OK] ax-claims mapper 추가: {claim}")

# 2) R1: ax-crm-web 공개 PKCE 클라이언트 + Redirect/WebOrigins + Audience 매퍼 보정
_, clients = api("GET", "/clients?clientId=ax-crm-web")
if not clients:
    st, res = api("POST", "/clients", {
        "clientId": "ax-crm-web",
        "enabled": True,
        "publicClient": True,
        "standardFlowEnabled": True,
        "directAccessGrantsEnabled": False,
        "implicitFlowEnabled": False,
        "serviceAccountsEnabled": False,
        "protocol": "openid-connect",
        "redirectUris": ["http://localhost:3003/crm.html", "http://localhost:3010/crm.html", "http://localhost:3003/*"],
        "webOrigins": ["http://localhost:3003", "http://localhost:3010"],
        "attributes": {
            "pkce.code.challenge.method": "S256",
            "post.logout.redirect.uris": "http://localhost:3003/crm.html##http://localhost:3010/crm.html##http://localhost:3010/##+",
        },
    })
    if st not in (200, 201, 409):
        raise SystemExit(f"[ERROR] ax-crm-web 생성 실패: HTTP {st} {res}")
    _, clients = api("GET", "/clients?clientId=ax-crm-web")

cid = clients[0]["id"]
_, cur = api("GET", f"/clients/{cid}")
cur.update({
    "enabled": True,
    "publicClient": True,
    "standardFlowEnabled": True,
    "directAccessGrantsEnabled": False,
    "implicitFlowEnabled": False,
    "serviceAccountsEnabled": False,
    "redirectUris": ["http://localhost:3003/crm.html", "http://localhost:3010/crm.html", "http://localhost:3003/*"],
    "webOrigins": ["http://localhost:3003", "http://localhost:3010"],
})
cur.setdefault("attributes", {}).update({
    "pkce.code.challenge.method": "S256",
    "post.logout.redirect.uris": "http://localhost:3003/crm.html##http://localhost:3010/crm.html##http://localhost:3010/##+",
})
st, res = api("PUT", f"/clients/{cid}", cur)
if st not in (200, 204):
    raise SystemExit(f"[ERROR] ax-crm-web 보정 실패: HTTP {st} {res}")

for sname in ("ax-claims", "email", "profile", "roles", "web-origins"):
    sc = next((s for s in scopes if s.get("name") == sname), None)
    if sc:
        api("PUT", f"/clients/{cid}/default-client-scopes/{sc['id']}", None)

_, cmappers = api("GET", f"/clients/{cid}/protocol-mappers/models")
if not any(m.get("name") == "ax-crm-web-audience" for m in (cmappers or [])):
    st, res = api("POST", f"/clients/{cid}/protocol-mappers/models", {
        "name": "ax-crm-web-audience",
        "protocol": "openid-connect",
        "protocolMapper": "oidc-audience-mapper",
        "config": {
            "included.client.audience": "ax-crm-web",
            "id.token.claim": "false",
            "access.token.claim": "true",
        },
    })
    if st not in (200, 201, 409):
        raise SystemExit(f"[ERROR] ax-crm-web audience 매퍼 실패: HTTP {st} {res}")
print("  [OK] ax-crm-web 클라이언트·PKCE S256·Redirect/Origins·Audience 매퍼 보정 완료")

# E2E: OIDC_AUDIENCE=ax-crm-web 적용 후에도 golden master(ax-e2e-cli 토큰)가 CRM API를 호출할 수 있도록 audience를 추가한다.
_, e2e = api("GET", "/clients?clientId=ax-e2e-cli")
if e2e:
    eid = e2e[0]["id"]
    _, emappers = api("GET", f"/clients/{eid}/protocol-mappers/models")
    if not any(m.get("name") == "ax-crm-web-audience" for m in (emappers or [])):
        st, res = api("POST", f"/clients/{eid}/protocol-mappers/models", {
            "name": "ax-crm-web-audience",
            "protocol": "openid-connect",
            "protocolMapper": "oidc-audience-mapper",
            "config": {
                "included.client.audience": "ax-crm-web",
                "id.token.claim": "false",
                "access.token.claim": "true",
            },
        })
        if st not in (200, 201, 409):
            raise SystemExit(f"[ERROR] ax-e2e-cli audience 매퍼 실패: HTTP {st} {res}")
    print("  [OK] ax-e2e-cli audience 매퍼(ax-crm-web) 보정 완료")
else:
    print("  [WARN] ax-e2e-cli 클라이언트가 없어 audience 매퍼를 건너뜀 (golden master 실행 후 이 스크립트를 다시 실행)")

# 3) R2: crm:* 10개 realm 역할 멱등 생성
CRM_ROLES = [
    "crm:viewer",
    "crm:operator",
    "crm:supervisor",
    "crm:admin",
    "crm:partner-sales",
    "crm:sales-representative",
    "crm:sales-manager",
    "crm:service-agent",
    "crm:service-manager",
    "crm:quality-liaison",
]
role_objs = {}
for rname in CRM_ROLES:
    st, role = api("GET", f"/roles/{urllib.request.quote(rname, safe='')}")
    if st == 404:
        st2, res2 = api("POST", "/roles", {"name": rname, "description": f"AX-CRM role {rname}"})
        if st2 not in (200, 201, 409):
            raise SystemExit(f"[ERROR] role {rname} 생성 실패: HTTP {st2} {res2}")
        _, role = api("GET", f"/roles/{urllib.request.quote(rname, safe='')}")
    role_objs[rname] = {"id": role["id"], "name": role["name"]}
print(f"  [OK] crm:* realm 역할 {len(role_objs)}개 준비 완료")

# 4) R2: 검증 사용자 시드 (회사 경계 AX + 범위 클레임 + 교차 검증 사용자)
TEST_USERS = [
    ("crm.viewer",      "CRM Viewer",      "AX",   ["KR01"],         ["AUTO"],         ["crm:viewer"]),
    ("crm.operator",    "CRM Operator",    "AX",   ["KR01"],         ["AUTO"],         ["crm:operator"]),
    ("crm.supervisor",  "CRM Supervisor",  "AX",   ["KR01"],         ["AUTO"],         ["crm:supervisor"]),
    ("crm.admin",       "CRM Admin",       "AX",   ["KR01", "VN01"], ["AUTO", "ELEC"], ["crm:admin"]),
    ("crm.sales",       "CRM Sales Rep",   "AX",   ["KR01"],         ["AUTO"],         ["crm:sales-representative"]),
    ("crm.sales.mgr",   "CRM Sales Mgr",   "AX",   ["KR01", "VN01"], ["AUTO", "ELEC"], ["crm:sales-manager"]),
    ("crm.service",     "CRM Service",     "AX",   ["KR01"],         ["AUTO"],         ["crm:service-agent"]),
    ("crm.service.mgr", "CRM Service Mgr", "AX",   ["KR01", "VN01"], ["AUTO", "ELEC"], ["crm:service-manager"]),
    ("crm.liaison",     "CRM Liaison",     "AX",   ["KR01"],         ["AUTO"],         ["crm:quality-liaison"]),
    ("crm.partner",     "CRM Partner",     "AX",   ["VN01"],         ["ELEC"],         ["crm:partner-sales"]),
    ("crm.unscoped",    "CRM Unscoped",    "AX",   [],               [],               ["crm:sales-representative"]),
    ("crm.other.co",    "CRM Other Co",    "C200", ["KR01"],         ["AUTO"],         ["crm:sales-representative"]),
]

for uname, full_name, comp, orgs, bus, uroles in TEST_USERS:
    attrs = {"company_code": [comp]}
    if orgs:
        attrs["sales_org_codes"] = orgs
    if bus:
        attrs["business_unit_codes"] = bus
    _, found = api("GET", f"/users?username={urllib.request.quote(uname)}&exact=true")
    if not found:
        st, res = api("POST", "/users", {
            "username": uname,
            "email": f"{uname}@ax-ep.example",
            "firstName": full_name,
            "lastName": "Test",
            "enabled": True,
            "emailVerified": True,
            "requiredActions": [],
            "attributes": attrs,
        })
        if st not in (200, 201, 409):
            raise SystemExit(f"[ERROR] 사용자 {uname} 생성 실패: HTTP {st} {res}")
        _, found = api("GET", f"/users?username={urllib.request.quote(uname)}&exact=true")
    uid = found[0]["id"]
    u_cur = found[0]
    u_cur["enabled"] = True
    u_cur["emailVerified"] = True
    u_cur["attributes"] = attrs
    api("PUT", f"/users/{uid}", u_cur)
    api("PUT", f"/users/{uid}/reset-password", {"type": "password", "value": test_pw, "temporary": False})
    api("POST", f"/users/{uid}/role-mappings/realm", [role_objs[r] for r in uroles])

# dev.admin에도 crm:admin + 전체 범위 속성 보강
_, dev_found = api("GET", "/users?username=dev.admin&exact=true")
if dev_found:
    du = dev_found[0]
    duid = du["id"]
    da = du.get("attributes") or {}
    da["company_code"] = ["AX"]
    da["sales_org_codes"] = ["KR01", "VN01"]
    da["business_unit_codes"] = ["AUTO", "ELEC"]
    du["attributes"] = da
    api("PUT", f"/users/{duid}", du)
    api("POST", f"/users/{duid}/role-mappings/realm", [role_objs["crm:admin"]])

print(f"  [OK] 검증 사용자 {len(TEST_USERS)}명 + dev.admin 보강 완료")
PY
