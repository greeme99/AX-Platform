#!/usr/bin/env bash
# P0-1 재현·검증 — openid scope 유무에 따른 Keycloak userinfo 응답을 실측한다.
#
# 배경: 수정 전 웹 클라이언트는 scope=ax-claims만 요청했다. Keycloak 26의 userinfo는 토큰에
# openid scope가 없으면 insufficient_scope(403)를 반환하므로, userinfo에 의존하는 ERP/R&D의
# SSO 세션 교환이 전부 실패한다. 이 스크립트가 A(openid 없음)=403, B(openid 있음)=200을 실측한다.
#
# 안전: 실제 ax-enterprise realm을 건드리지 않는다. 일회용 realm(p01-verify)을 만들고 끝에 삭제한다.
# 브라우저 PKCE 없이 토큰을 얻기 위해 일회용 realm 안에만 direct-grant 클라이언트를 둔다.
# openid scope 동작은 토큰 획득 방식과 무관하므로 이 격리로 충분하다.
#
# 사용법:  KEYCLOAK_BASE=http://localhost:8081 KEYCLOAK_ADMIN=admin KEYCLOAK_ADMIN_PASSWORD=admin \
#          bash verify-openid-scope.sh
set -euo pipefail

KC="${KEYCLOAK_BASE:-http://localhost:8081}"
ADMIN="${KEYCLOAK_ADMIN:-admin}"
ADMIN_PW="${KEYCLOAK_ADMIN_PASSWORD:-admin}"
REALM="p01-verify"

need() { command -v "$1" >/dev/null || { echo "필수 도구 없음: $1"; exit 1; }; }
need curl; need python3
J() { python3 -c 'import json,sys;d=json.load(sys.stdin);exec("v=d\nfor k in sys.argv[1:]:v=v[int(k)] if k.lstrip(chr(45)).isdigit() else v[k]\nprint(v)")' "$@"; }
scopeclaim() { python3 -c 'import json,sys,base64;p=sys.argv[1].split(".")[1];p+="="*(-len(p)%4);print(json.loads(base64.urlsafe_b64decode(p)).get("scope"))' "$1"; }

AT=$(curl -fsS -X POST "$KC/realms/master/protocol/openid-connect/token" \
  -d client_id=admin-cli -d "username=$ADMIN" -d "password=$ADMIN_PW" -d grant_type=password | J access_token)
H=(-H "Authorization: Bearer $AT" -H 'content-type: application/json')

cleanup() { curl -sS -o /dev/null "${H[@]}" -X DELETE "$KC/admin/realms/$REALM" 2>/dev/null || true; }
trap cleanup EXIT
cleanup  # 이전 잔여 realm 제거

curl -sS -o /dev/null "${H[@]}" -X POST "$KC/admin/realms" -d "{\"realm\":\"$REALM\",\"enabled\":true}"
curl -sS -o /dev/null "${H[@]}" -X POST "$KC/admin/realms/$REALM/client-scopes" \
  -d '{"name":"ax-claims","protocol":"openid-connect","attributes":{"include.in.token.scope":"true"},"protocolMappers":[{"name":"ax-email","protocol":"openid-connect","protocolMapper":"oidc-usermodel-property-mapper","config":{"user.attribute":"email","claim.name":"email","jsonType.label":"String","access.token.claim":"true","userinfo.token.claim":"true"}}]}'
SCID=$(curl -fsS "${H[@]}" "$KC/admin/realms/$REALM/client-scopes" | python3 -c 'import json,sys;print(next(s["id"] for s in json.load(sys.stdin) if s["name"]=="ax-claims"))')
curl -sS -o /dev/null "${H[@]}" -X POST "$KC/admin/realms/$REALM/clients" \
  -d '{"clientId":"repro-cli","enabled":true,"publicClient":true,"directAccessGrantsEnabled":true,"standardFlowEnabled":false,"protocol":"openid-connect"}'
CID=$(curl -fsS "${H[@]}" "$KC/admin/realms/$REALM/clients?clientId=repro-cli" | J 0 id)
curl -sS -o /dev/null "${H[@]}" -X PUT "$KC/admin/realms/$REALM/clients/$CID/optional-client-scopes/$SCID"
curl -sS -o /dev/null "${H[@]}" -X POST "$KC/admin/realms/$REALM/users" \
  -d '{"username":"u@ax.local","email":"u@ax.local","enabled":true}'
USERID=$(curl -fsS "${H[@]}" "$KC/admin/realms/$REALM/users?username=u@ax.local" | J 0 id)
# 프로필 필수값(firstName/lastName)과 emailVerified를 채워야 direct grant가 "Account is not fully set up"를 피한다.
curl -sS -o /dev/null "${H[@]}" -X PUT "$KC/admin/realms/$REALM/users/$USERID" \
  -d '{"emailVerified":true,"enabled":true,"firstName":"AX","lastName":"User","requiredActions":[]}'
curl -sS -o /dev/null "${H[@]}" -X PUT "$KC/admin/realms/$REALM/users/$USERID/reset-password" \
  -d '{"type":"password","value":"pw","temporary":false}'

tok() { curl -fsS -X POST "$KC/realms/$REALM/protocol/openid-connect/token" \
  -d client_id=repro-cli -d username=u@ax.local -d password=pw -d grant_type=password --data-urlencode "scope=$1"; }
ui() { curl -sS -o /tmp/p01-ui.json -w '%{http_code}' -H "Authorization: Bearer $1" "$KC/realms/$REALM/protocol/openid-connect/userinfo"; }

echo "================= P0-1 검증 (realm=$REALM, 자동 삭제) ================="
AC=$(tok "ax-claims" | J access_token)
echo "[A] 수정 전  scope=\"ax-claims\""
echo "    token.scope   = \"$(scopeclaim "$AC")\"   (openid 없음)"
printf "    userinfo      = HTTP %s\n" "$(ui "$AC")"
BC=$(tok "openid ax-claims" | J access_token)
echo "[B] 수정 후  scope=\"openid ax-claims\""
echo "    token.scope   = \"$(scopeclaim "$BC")\""
printf "    userinfo      = HTTP %s  %s\n" "$(ui "$BC")" "$(cat /tmp/p01-ui.json)"
echo "=================================================================="
echo "판정: A=403, B=200 이면 P0-1(openid 누락)이 SSO 실패의 실제 원인으로 확정."
