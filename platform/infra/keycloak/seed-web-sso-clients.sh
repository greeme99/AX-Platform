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

AX_CLAIMS_SCOPE_ID=$(kc_get '/client-scopes' | python3 -c '
import json, sys
print(next(scope["id"] for scope in json.load(sys.stdin) if scope["name"] == "ax-claims"))
')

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
import json, sys
client = json.load(sys.stdin)
origin = sys.argv[1]
# 기본 client scope는 덮어쓰지 않고 병합한다. basic/profile/email/roles/web-origins/acr를 제거하면
# sub, auth_time, CORS allowed-origins 클레임이 사라져 userinfo와 토큰 교환이 깨진다.
required_scopes = ["basic", "profile", "email", "roles", "web-origins", "acr", "ax-claims"]
merged_scopes = list(client.get("defaultClientScopes") or [])
for scope in required_scopes:
    if scope not in merged_scopes:
        merged_scopes.append(scope)
client.update({
  "enabled": True,
  "publicClient": True,
  "standardFlowEnabled": True,
  "directAccessGrantsEnabled": False,
  "implicitFlowEnabled": False,
  "serviceAccountsEnabled": False,
  "redirectUris": [origin + "/*"],
  "webOrigins": [origin],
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
  code=$(kc_put_empty "/clients/$client_uuid/default-client-scopes/$AX_CLAIMS_SCOPE_ID")
  case "$code" in
    204|409) ;;
    *) echo "기본 client scope 연결 실패. $client_id HTTP $code"; return 1 ;;
  esac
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
seed_client ax-erp-web http://localhost:5183
seed_client ax-rnd-web http://localhost:3007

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
  "attributes": {"company_code": ["1000"], "plant_codes": ["P100"]},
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
