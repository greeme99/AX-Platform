#!/usr/bin/env bash
# All-in-One, ERP, R&D 웹의 Authorization Code + PKCE 공개 클라이언트를 멱등 등록한다.
set -euo pipefail

KC="${KEYCLOAK_BASE:-http://localhost:8081}"
REALM="${KEYCLOAK_REALM:-ax-enterprise}"
ADMIN="${KEYCLOAK_ADMIN:-admin}"
ADMIN_PW="${KEYCLOAK_ADMIN_PASSWORD:-admin}"

need() { command -v "$1" >/dev/null 2>&1 || { echo "필수 도구 없음. $1"; exit 1; }; }
need curl
need python3

jget() { python3 -c '
import json, sys
try:
    value = json.load(sys.stdin)
    for key in sys.argv[1:]:
        value = value[int(key)] if key.lstrip("-").isdigit() else value[key]
    print(value)
except Exception:
    sys.exit(1)
' "$@" 2>/dev/null; }

TOKEN=$(curl -fsS -X POST "$KC/realms/master/protocol/openid-connect/token" \
  -d client_id=admin-cli -d "username=$ADMIN" -d "password=$ADMIN_PW" -d grant_type=password | jget access_token)
[ -n "${TOKEN:-}" ] || { echo "Keycloak 관리자 토큰을 얻지 못했습니다."; exit 1; }

A=(-H "Authorization: Bearer $TOKEN" -H 'content-type: application/json')
kc_get() { curl -fsS "${A[@]}" "$KC/admin/realms/$REALM$1"; }
kc_post() { curl -sS -o /dev/null -w '%{http_code}' -X POST "${A[@]}" "$KC/admin/realms/$REALM$1" -d "$2"; }
kc_put() { curl -fsS -o /dev/null -w '%{http_code}' -X PUT "${A[@]}" "$KC/admin/realms/$REALM$1" -d "$2"; }
kc_put_empty() { curl -sS -o /dev/null -w '%{http_code}' -X PUT "${A[@]}" "$KC/admin/realms/$REALM$1"; }

# 표준 OIDC Client Scope(email, profile, roles, web-origins)가 realm JSON import로 누락된 경우 멱등 보완한다.
for scope_payload in \
  '{"name":"email","description":"OpenID Connect built-in scope: email","protocol":"openid-connect","attributes":{"include.in.token.scope":"true","display.on.consent.screen":"true"},"protocolMappers":[{"name":"email","protocol":"openid-connect","protocolMapper":"oidc-usermodel-property-mapper","config":{"user.attribute":"email","claim.name":"email","jsonType.label":"String","id.token.claim":"true","access.token.claim":"true","userinfo.token.claim":"true"}},{"name":"email verified","protocol":"openid-connect","protocolMapper":"oidc-usermodel-property-mapper","config":{"user.attribute":"emailVerified","claim.name":"email_verified","jsonType.label":"boolean","id.token.claim":"true","access.token.claim":"true","userinfo.token.claim":"true"}}]}' \
  '{"name":"profile","description":"OpenID Connect built-in scope: profile","protocol":"openid-connect","attributes":{"include.in.token.scope":"true","display.on.consent.screen":"true"},"protocolMappers":[{"name":"username","protocol":"openid-connect","protocolMapper":"oidc-usermodel-property-mapper","config":{"user.attribute":"username","claim.name":"preferred_username","jsonType.label":"String","id.token.claim":"true","access.token.claim":"true","userinfo.token.claim":"true"}},{"name":"full name","protocol":"openid-connect","protocolMapper":"oidc-full-name-mapper","config":{"id.token.claim":"true","access.token.claim":"true","userinfo.token.claim":"true"}},{"name":"given name","protocol":"openid-connect","protocolMapper":"oidc-usermodel-property-mapper","config":{"user.attribute":"firstName","claim.name":"given_name","jsonType.label":"String","id.token.claim":"true","access.token.claim":"true","userinfo.token.claim":"true"}},{"name":"family name","protocol":"openid-connect","protocolMapper":"oidc-usermodel-property-mapper","config":{"user.attribute":"lastName","claim.name":"family_name","jsonType.label":"String","id.token.claim":"true","access.token.claim":"true","userinfo.token.claim":"true"}}]}' \
  '{"name":"roles","description":"OpenID Connect scope for add user roles to the access token","protocol":"openid-connect","attributes":{"include.in.token.scope":"false","display.on.consent.screen":"true"},"protocolMappers":[{"name":"realm roles","protocol":"openid-connect","protocolMapper":"oidc-usermodel-realm-role-mapper","config":{"claim.name":"realm_access.roles","multivalued":"true","jsonType.label":"String","access.token.claim":"true"}}]}' \
  '{"name":"web-origins","description":"OpenID Connect scope for add allowed web origins to the access token","protocol":"openid-connect","attributes":{"include.in.token.scope":"false","display.on.consent.screen":"false"},"protocolMappers":[{"name":"allowed web origins","protocol":"openid-connect","protocolMapper":"oidc-allowed-origins-mapper","config":{}}]}'
do
  code=$(kc_post '/client-scopes' "$scope_payload")
  case "$code" in
    201|409) ;;
    *) echo "표준 스코프 생성 실패 HTTP $code"; exit 1 ;;
  esac
done

export SCOPE_MAP_JSON
SCOPE_MAP_JSON=$(kc_get '/client-scopes')
AX_CLAIMS_SCOPE_ID=$(printf '%s' "$SCOPE_MAP_JSON" | python3 -c '
import json, sys
print(next(scope["id"] for scope in json.load(sys.stdin) if scope["name"] == "ax-claims"))
')
for def_scope in email profile roles web-origins ax-claims; do
  def_id=$(printf '%s' "$SCOPE_MAP_JSON" | python3 -c '
import json, sys
name = sys.argv[1]
print(next((s["id"] for s in json.load(sys.stdin) if s["name"] == name), ""))
' "$def_scope")
  [ -n "$def_id" ] && kc_put_empty "/default-default-client-scopes/$def_id" >/dev/null || true
done

seed_client() {
  local client_id="$1" origin="$2" clients client_uuid current updated code
  clients=$(kc_get "/clients?clientId=$client_id")
  client_uuid=$(printf '%s' "$clients" | jget 0 id || true)
  if [ -z "$client_uuid" ]; then
    code=$(kc_post '/clients' "{\"clientId\":\"$client_id\",\"enabled\":true,\"publicClient\":true,\"standardFlowEnabled\":true,\"directAccessGrantsEnabled\":false,\"implicitFlowEnabled\":false,\"serviceAccountsEnabled\":false,\"protocol\":\"openid-connect\",\"redirectUris\":[\"$origin/*\"],\"webOrigins\":[\"$origin\"],\"attributes\":{\"pkce.code.challenge.method\":\"S256\",\"post.logout.redirect.uris\":\"+\"}}")
    [ "$code" = "201" ] || { echo "클라이언트 생성 실패. $client_id HTTP $code"; return 1; }
    clients=$(kc_get "/clients?clientId=$client_id")
    client_uuid=$(printf '%s' "$clients" | jget 0 id)
  fi
  current=$(kc_get "/clients/$client_uuid")
  updated=$(printf '%s' "$current" | python3 -c '
import json, os, sys
client = json.load(sys.stdin)
origin = sys.argv[1]
existing_names = {s["name"] for s in json.loads(os.environ["SCOPE_MAP_JSON"])}
required_scopes = [s for s in ["ax-claims", "profile", "email", "roles", "web-origins"] if s in existing_names]
merged_scopes = [s for s in (client.get("defaultClientScopes") or []) if s in existing_names]
for scope in required_scopes:
    if scope not in merged_scopes:
        merged_scopes.append(scope)
redirects = [origin + "/*", origin + "/"]
origins = [origin, "+"]
if client.get("clientId") == "ax-erp-web":
  redirects = [
    "http://localhost:5183/*", "http://localhost:5183/", "http://127.0.0.1:5183/*",
    "http://localhost:5184/*", "http://localhost:5184/", "http://127.0.0.1:5184/*",
    "http://localhost:8000/*", "http://localhost:8000/", "http://127.0.0.1:8000/*",
  ]
  origins = ["http://localhost:5183", "http://127.0.0.1:5183", "http://localhost:5184", "http://127.0.0.1:5184", "http://localhost:8000", "http://127.0.0.1:8000", "+"]
client.update({
  "enabled": True,
  "publicClient": True,
  "standardFlowEnabled": True,
  "directAccessGrantsEnabled": False,
  "implicitFlowEnabled": False,
  "serviceAccountsEnabled": False,
  "redirectUris": redirects,
  "webOrigins": origins,
  "defaultClientScopes": merged_scopes,
})
client.setdefault("attributes", {}).update({
  "pkce.code.challenge.method": "S256",
  "post.logout.redirect.uris": "+",
})
print(json.dumps(client))
' "$origin")
  code=$(kc_put "/clients/$client_uuid" "$updated")
  case "$code" in
    200|204) echo "준비 완료. $client_id" ;;
    *) echo "클라이언트 보정 실패. $client_id HTTP $code"; return 1 ;;
  esac
  for sname in ax-claims email profile roles web-origins; do
    sid=$(printf '%s' "$SCOPE_MAP_JSON" | python3 -c '
import json, sys
name = sys.argv[1]
print(next((s["id"] for s in json.load(sys.stdin) if s["name"] == name), ""))
' "$sname")
    if [ -n "$sid" ]; then
      code=$(kc_put_empty "/clients/$client_uuid/default-client-scopes/$sid")
      case "$code" in
        204|409) ;;
        *) echo "기본 client scope 연결 실패. $client_id $sname HTTP $code"; return 1 ;;
      esac
    fi
  done
  for mapper in sub email; do
    if [ "$mapper" = sub ]; then
      mapper_json='{"name":"ax-sub","protocol":"openid-connect","protocolMapper":"oidc-usermodel-property-mapper","config":{"user.attribute":"id","claim.name":"sub","jsonType.label":"String","access.token.claim":"true","id.token.claim":"true","userinfo.token.claim":"true"}}'
    else
      mapper_json='{"name":"ax-email","protocol":"openid-connect","protocolMapper":"oidc-usermodel-property-mapper","config":{"user.attribute":"email","claim.name":"email","jsonType.label":"String","access.token.claim":"true","id.token.claim":"true","userinfo.token.claim":"true"}}'
    fi
    code=$(kc_post "/clients/$client_uuid/protocol-mappers/models" "$mapper_json")
    case "$code" in
      201|409) ;;
      *) echo "클레임 매퍼 등록 실패. $client_id $mapper HTTP $code"; return 1 ;;
    esac
  done
}

seed_client ax-platform-web http://localhost:3010
seed_client ax-mes-web http://localhost:3000
seed_client ax-erp-web http://127.0.0.1:5184
# ax-erp-api(:4020)는 KEYCLOAK_AUDIENCE=ax-erp-api를 검증하므로 ax-erp-web 토큰에 aud 클레임을 포함한다.
ERP_CLIENT_UUID=$(kc_get "/clients?clientId=ax-erp-web" | jget 0 id || true)
if [ -n "${ERP_CLIENT_UUID:-}" ]; then
  kc_post "/clients/$ERP_CLIENT_UUID/protocol-mappers/models" \
    '{"name":"ax-erp-api-audience","protocol":"openid-connect","protocolMapper":"oidc-audience-mapper","config":{"included.client.audience":"ax-erp-api","id.token.claim":"false","access.token.claim":"true"}}' >/dev/null || true
fi
seed_client ax-rnd-web http://localhost:3007
seed_client ax-plm-web http://localhost:3001
seed_client ax-wms-web http://localhost:3002
seed_client ax-crm-web http://localhost:3003
seed_client ax-qms-web http://localhost:3004
seed_client ax-ppmrp-web http://localhost:3006
seed_client ax-eis-web http://localhost:3008
seed_client ax-scm-web http://localhost:3009
seed_client ax-pm-web http://localhost:3005
seed_client ax-ehs-web http://localhost:3014

# 표준 도메인 Realm 역할 멱등 등록 (REQ-EHS-02 · REQ-WMS-02)
seed_role() {
  local role_name="$1" desc="$2" payload code
  payload=$(python3 -c 'import json, sys; print(json.dumps({"name": sys.argv[1], "description": sys.argv[2]}))' "$role_name" "$desc")
  code=$(kc_post '/roles' "$payload")
  case "$code" in
    201|409) echo "역할 준비 완료. $role_name ($code)" ;;
    *) echo "역할 등록 실패. $role_name HTTP $code"; return 1 ;;
  esac
}

seed_role "ehs:admin" "본사 EHS 총괄 관리자"
seed_role "ehs:site_manager" "사업장 안전보건관리책임자"
seed_role "ehs:safety_officer" "안전·보건 담당자"
seed_role "ehs:env_officer" "환경·화학물질 담당자"
seed_role "ehs:inspector" "현장 순찰자·작업반장"
seed_role "wms:viewer" "WMS 읽기 전용 조회"
seed_role "wms:operator" "WMS 입출고·피킹·실사 실행"
seed_role "wms:approver" "WMS 재고조정·실사 확정 승인"
seed_role "wms:admin" "WMS 창고·로케이션 마스터 관리"
seed_role "platform:executive" "경영진 전사 KPI 조회"
seed_role "platform:auditor" "전 도메인 감사 읽기 전용"

if [ -n "${AX_PORTAL_SSO_EMAIL:-}" ] && [ -n "${AX_PORTAL_SSO_PASSWORD:-}" ]; then
  USER_ID=$(kc_get "/users?email=${AX_PORTAL_SSO_EMAIL}&exact=true" | jget 0 id || true)
  USER_JSON=$(python3 -c '
import json, os
print(json.dumps({
  "username": os.environ["AX_PORTAL_SSO_EMAIL"],
  "email": os.environ["AX_PORTAL_SSO_EMAIL"],
  "enabled": True,
  "emailVerified": True,
  "firstName": "AX Platform",
  "lastName": "Administrator",
  "requiredActions": [],
  "attributes": {"company_code": ["AX"], "plant_codes": ["P100"]},
}))
')
  if [ -z "$USER_ID" ]; then
    code=$(kc_post '/users' "$USER_JSON")
    [ "$code" = "201" ] || { echo "통합 SSO 사용자 생성 실패. HTTP $code"; exit 1; }
    USER_ID=$(kc_get "/users?email=${AX_PORTAL_SSO_EMAIL}&exact=true" | jget 0 id)
  else
    code=$(kc_put "/users/$USER_ID" "$USER_JSON")
    case "$code" in 200|204) ;; *) echo "통합 SSO 사용자 보정 실패. HTTP $code"; exit 1 ;; esac
  fi
  code=$(kc_put "/users/$USER_ID/reset-password" "{\"type\":\"password\",\"value\":\"$AX_PORTAL_SSO_PASSWORD\",\"temporary\":false}")
  case "$code" in
    200|204) echo "통합 SSO 사용자 준비 완료." ;;
    *) echo "통합 SSO 사용자 비밀번호 설정 실패. HTTP $code"; exit 1 ;;
  esac
fi
