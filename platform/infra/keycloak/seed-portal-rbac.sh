#!/usr/bin/env bash
# AX Portal SSO 3-티어 RBAC 시드 (2026-07-31).
#
# 권한 체계:
#   - 상위 역할(portal-admin/portal-master/portal-pmo) 보유자 → 전체 시스템 SSO.
#   - 그 외 사용자 → 소속 시스템 그룹(sys-*)이 2개 이상이면 "등록된 시스템에 한해" SSO.
#   - 등록 시스템이 1개 이하면 → 개별 시스템 계정 로그인(SSO 카드 비활성).
# 이 판정은 포털이 userinfo의 portal_roles / entitled_systems 클레임으로 수행한다.
# 본 스크립트는 그 역할·그룹·클레임 매퍼를 멱등 등록하고, 배포 전 임시 통일 계정을 시드한다.
#
# 사전: seed-web-sso-clients.sh가 먼저 실행돼 ax-platform-web 클라이언트가 있어야 한다.
set -euo pipefail

KC="${KEYCLOAK_BASE:-http://localhost:8081}"
REALM="${KEYCLOAK_REALM:-ax-enterprise}"
ADMIN="${KEYCLOAK_ADMIN:-admin}"
ADMIN_PW="${KEYCLOAK_ADMIN_PASSWORD:-admin}"

# 배포 전 임시 통일 계정. 배포 시 반드시 제거/교체한다.
TEMP_USER="${AX_TEMP_USER:-greeme}"
TEMP_PW="${AX_TEMP_PASSWORD:?Set AX_TEMP_PASSWORD}"
TEMP_EMAIL="${AX_TEMP_EMAIL:-greeme@ax.local}"

# 포털 카드와 1:1로 맞춘 시스템 코드. 그룹명은 sys-<code>.
SYSTEMS=(mes plm wms qms crm ppmrp scm erp rnd)
SUPER_ROLES=(portal-admin portal-master portal-pmo)

need(){ command -v "$1" >/dev/null || { echo "필수 도구 없음: $1"; exit 1; }; }
need curl; need python3
J(){ python3 -c 'import json,sys;d=json.load(sys.stdin);exec("v=d\nfor k in sys.argv[1:]:v=v[int(k)] if k.lstrip(chr(45)).isdigit() else v[k]\nprint(v)")' "$@"; }

TOKEN=$(curl -fsS -X POST "$KC/realms/master/protocol/openid-connect/token" \
  -d client_id=admin-cli -d "username=$ADMIN" -d "password=$ADMIN_PW" -d grant_type=password | J access_token)
[ -n "${TOKEN:-}" ] || { echo "Keycloak 관리자 토큰 실패"; exit 1; }
H=(-H "Authorization: Bearer $TOKEN" -H 'content-type: application/json')
A_DEL=(-H "Authorization: Bearer $TOKEN")
kc_get(){ curl -fsS "${H[@]}" "$KC/admin/realms/$REALM$1"; }
kc_post(){ curl -sS -o /dev/null -w '%{http_code}' -X POST "${H[@]}" "$KC/admin/realms/$REALM$1" -d "$2"; }
kc_put(){ curl -sS -o /dev/null -w '%{http_code}' -X PUT "${H[@]}" "$KC/admin/realms/$REALM$1" -d "$2"; }

echo "== 1. 상위 역할(realm role) 등록"
for role in "${SUPER_ROLES[@]}"; do
  code=$(kc_post '/roles' "{\"name\":\"$role\",\"description\":\"AX Portal 전체 SSO 권한\"}")
  case "$code" in 201|409) echo "  role $role ($code)";; *) echo "  role $role 실패 HTTP $code"; exit 1;; esac
done

echo "== 2. 시스템 그룹(sys-*) 등록"
for sys in "${SYSTEMS[@]}"; do
  code=$(kc_post '/groups' "{\"name\":\"sys-$sys\"}")
  case "$code" in 201|409) echo "  group sys-$sys ($code)";; *) echo "  group sys-$sys 실패 HTTP $code"; exit 1;; esac
done

echo "== 3. 포털 클라이언트(ax-platform-web) 클레임 매퍼 등록"
CID=$(kc_get "/clients?clientId=ax-platform-web" | J 0 id)
[ -n "${CID:-}" ] || { echo "ax-platform-web 클라이언트 없음. seed-web-sso-clients.sh 먼저 실행"; exit 1; }
add_mapper(){
  local json="$1" name="$2"
  local code; code=$(kc_post "/clients/$CID/protocol-mappers/models" "$json")
  case "$code" in 201|409) echo "  mapper $name ($code)";; *) echo "  mapper $name 실패 HTTP $code"; exit 1;; esac
}
# 소속 시스템 그룹 → entitled_systems 클레임(경로 없이 그룹명만). userinfo에도 포함.
add_mapper '{"name":"entitled-systems","protocol":"openid-connect","protocolMapper":"oidc-group-membership-mapper","config":{"claim.name":"entitled_systems","full.path":"false","id.token.claim":"true","access.token.claim":"true","userinfo.token.claim":"true"}}' entitled-systems
# 상위 역할 → portal_roles 클레임(다중값). userinfo에도 포함.
add_mapper '{"name":"portal-roles","protocol":"openid-connect","protocolMapper":"oidc-usermodel-realm-role-mapper","config":{"claim.name":"portal_roles","multivalued":"true","jsonType.label":"String","id.token.claim":"true","access.token.claim":"true","userinfo.token.claim":"true"}}' portal-roles

echo "== 4. 임시 통일 계정 시드 ($TEMP_USER / 배포 전 전용)"
export TEMP_USER TEMP_EMAIL TEMP_PW
# username → email 순으로 찾는다. 과거 시드가 username을 이메일로 만들어 둔 경우까지 흡수한다.
USERID=$(kc_get "/users?username=$TEMP_USER&exact=true" 2>/dev/null | J 0 id 2>/dev/null || true)
[ -n "$USERID" ] || USERID=$(kc_get "/users?email=$TEMP_EMAIL&exact=true" 2>/dev/null | J 0 id 2>/dev/null || true)

# 생성용(username 포함)과 갱신용(username 제외) JSON을 분리한다.
# Keycloak 24+는 기존 사용자의 username 변경을 error-user-attribute-read-only(400)로 거부하므로
# 갱신 시에는 username을 절대 보내지 않는다.
CREATE_JSON=$(python3 -c '
import json, os
print(json.dumps({
  "username": os.environ["TEMP_USER"], "email": os.environ["TEMP_EMAIL"],
  "emailVerified": True, "enabled": True,
  "firstName": "AX", "lastName": "Temp", "requiredActions": []
}))' )
UPDATE_JSON=$(python3 -c '
import json, os
print(json.dumps({
  "email": os.environ["TEMP_EMAIL"], "emailVerified": True, "enabled": True,
  "firstName": "AX", "lastName": "Temp", "requiredActions": []
}))' )

if [ -n "$USERID" ]; then
  EXISTING=$(kc_get "/users/$USERID" | J username)
  if [ "$EXISTING" != "$TEMP_USER" ]; then
    # 과거 시드가 username을 이메일로 만들어 둔 경우. Keycloak은 username 변경을 거부하므로
    # (error-user-attribute-read-only) 개발 전용 임시계정을 지우고 올바른 ID로 다시 만든다.
    echo "  기존 username '$EXISTING'가 '$TEMP_USER'와 다르다. 임시계정을 재생성한다."
    curl -sS -o /dev/null -X DELETE "${A_DEL[@]}" "$KC/admin/realms/$REALM/users/$USERID" 2>/dev/null || true
    USERID=""
  fi
fi

if [ -z "$USERID" ]; then
  code=$(kc_post '/users' "$CREATE_JSON"); [ "$code" = "201" ] || { echo "임시계정 생성 실패 HTTP $code"; exit 1; }
  USERID=$(kc_get "/users?username=$TEMP_USER&exact=true" | J 0 id)
else
  code=$(kc_put "/users/$USERID" "$UPDATE_JSON")
  case "$code" in 200|204) ;; *) echo "임시계정 보정 실패 HTTP $code"; exit 1 ;; esac
fi
kc_put "/users/$USERID/reset-password" "{\"type\":\"password\",\"value\":\"$TEMP_PW\",\"temporary\":false}" >/dev/null
# 임시계정은 개발 편의를 위해 portal-admin → 전체 시스템 SSO.
ROLE_JSON=$(kc_get "/roles/portal-admin")
RID=$(printf '%s' "$ROLE_JSON" | J id); RNAME=$(printf '%s' "$ROLE_JSON" | J name)
kc_post "/users/$USERID/role-mappings/realm" "[{\"id\":\"$RID\",\"name\":\"$RNAME\"}]" >/dev/null
echo "  $TEMP_USER 준비 완료 (portal-admin, 비밀번호는 저장소에 남기지 않음)"

echo "완료. 포털은 userinfo의 portal_roles/entitled_systems로 SSO/개별로그인을 분기한다."
echo "티어 검증 예: 특정 사용자를 sys-erp·sys-rnd 그룹에 넣으면 그 2개만 SSO, 나머지는 개별 로그인."
