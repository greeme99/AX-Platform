#!/usr/bin/env bash
# QMS 검사기준 승인 관통에 필요한 개발용 3-actor와 OIDC 클라이언트를 멱등 시드한다.
set -uo pipefail

KC="${KEYCLOAK_BASE:-http://localhost:8081}"
REALM="${KEYCLOAK_REALM:-ax-enterprise}"
ADMIN="${KEYCLOAK_ADMIN:-admin}"
ADMIN_PW="${KEYCLOAK_ADMIN_PASSWORD:-admin}"
CLIENT_ID="${QMS_TOKEN_CLIENT:-ax-qms-api}"
COMPANY="${QMS_COMPANY_CODE:-AX}"
PLANT="${QMS_PLANT_CODE:-P100}"
USER_PW="${QMS_ACTOR_PASSWORD:?Set QMS_ACTOR_PASSWORD}"

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); printf '  OK    %s\n' "$1"; }
ng() { FAIL=$((FAIL + 1)); printf '  FAIL  %s. %s\n' "$1" "$2"; }
step() { printf '\n=== %s ===\n' "$1"; }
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

step "0. Keycloak 관리자 토큰"
TOKEN=$(curl -sS -X POST "$KC/realms/master/protocol/openid-connect/token" \
  -d client_id=admin-cli -d "username=$ADMIN" -d "password=$ADMIN_PW" -d grant_type=password | jget access_token)
if [ -z "${TOKEN:-}" ]; then
  ng "관리자 토큰" "Keycloak 기동과 개발 관리자 계정을 확인한다"
  exit 1
fi
ok "관리자 토큰 획득"
A=(-H "Authorization: Bearer $TOKEN" -H 'content-type: application/json')
kc_get() { curl -sS "${A[@]}" "$KC/admin/realms/$REALM$1"; }
kc_post() { curl -sS -o /dev/null -w '%{http_code}' -X POST "${A[@]}" "$KC/admin/realms/$REALM$1" -d "$2"; }
kc_put() { curl -sS -o /dev/null -w '%{http_code}' -X PUT "${A[@]}" "$KC/admin/realms/$REALM$1" -d "$2"; }

step "1. Keycloak 24 사용자 프로필과 필수 액션"
PROFILE=$(kc_get '/users/profile')
if [ -n "$PROFILE" ]; then
  UPDATED=$(printf '%s' "$PROFILE" | python3 -c '
import json, sys
value = json.load(sys.stdin)
value["unmanagedAttributePolicy"] = "ENABLED"
print(json.dumps(value))
')
  CODE=$(kc_put '/users/profile' "$UPDATED")
  case "$CODE" in 200|204) ok "unmanagedAttributePolicy=ENABLED" ;; *) ng "사용자 프로필" "HTTP $CODE" ;; esac
else
  ng "사용자 프로필" "응답이 없다"
fi

for action in VERIFY_PROFILE UPDATE_PROFILE VERIFY_EMAIL UPDATE_PASSWORD CONFIGURE_TOTP delete_account TERMS_AND_CONDITIONS; do
  CURRENT=$(kc_get "/authentication/required-actions/$action")
  [ -n "$CURRENT" ] && [ "$CURRENT" != "{}" ] || continue
  UPDATED=$(printf '%s' "$CURRENT" | python3 -c '
import json, sys
value = json.load(sys.stdin)
value["enabled"] = False
value["defaultAction"] = False
print(json.dumps(value))
')
  CODE=$(kc_put "/authentication/required-actions/$action" "$UPDATED")
  case "$CODE" in 200|204) ok "필수 액션 비활성 $action" ;; *) ng "필수 액션 $action" "HTTP $CODE" ;; esac
done

step "2. QMS 역할과 토큰 클라이언트"
for role in qms:engineer qms:reviewer qms:approver qms:inspector qms:viewer qms:effectiveness-reviewer plm:viewer; do
  CODE=$(kc_post '/roles' "{\"name\":\"$role\",\"description\":\"AX-QMS $role\"}")
  case "$CODE" in 201|409) ok "역할 준비 $role" ;; *) ng "역할 $role" "HTTP $CODE" ;; esac
done

CLIENTS=$(kc_get "/clients?clientId=$CLIENT_ID")
CLIENT_UUID=$(printf '%s' "$CLIENTS" | jget 0 id)
if [ -z "${CLIENT_UUID:-}" ]; then
  CODE=$(kc_post '/clients' "{\"clientId\":\"$CLIENT_ID\",\"enabled\":true,\"publicClient\":true,\"directAccessGrantsEnabled\":true,\"standardFlowEnabled\":false,\"serviceAccountsEnabled\":false,\"protocol\":\"openid-connect\"}")
  case "$CODE" in 201) ok "토큰 클라이언트 생성 $CLIENT_ID" ;; *) ng "토큰 클라이언트 생성" "HTTP $CODE" ;; esac
  CLIENT_UUID=$(kc_get "/clients?clientId=$CLIENT_ID" | jget 0 id)
fi
if [ -z "${CLIENT_UUID:-}" ]; then
  ng "토큰 클라이언트 조회" "UUID가 없다"
  exit 1
fi
CLIENT=$(kc_get "/clients/$CLIENT_UUID")
CLIENT=$(printf '%s' "$CLIENT" | python3 -c '
import json, sys
value = json.load(sys.stdin)
value["enabled"] = True
value["publicClient"] = True
value["directAccessGrantsEnabled"] = True
value["standardFlowEnabled"] = False
value["serviceAccountsEnabled"] = False
print(json.dumps(value))
')
CODE=$(kc_put "/clients/$CLIENT_UUID" "$CLIENT")
case "$CODE" in 200|204) ok "토큰 클라이언트 direct grant 보정" ;; *) ng "토큰 클라이언트 보정" "HTTP $CODE" ;; esac

add_mapper() {
  CODE=$(kc_post "/clients/$CLIENT_UUID/protocol-mappers/models" "$2")
  case "$CODE" in 201|409) ok "클레임 매퍼 $1" ;; *) ng "클레임 매퍼 $1" "HTTP $CODE" ;; esac
}
add_mapper sub '{"name":"ax-sub","protocol":"openid-connect","protocolMapper":"oidc-usermodel-property-mapper","config":{"user.attribute":"id","claim.name":"sub","jsonType.label":"String","access.token.claim":"true","id.token.claim":"true","userinfo.token.claim":"true"}}'
add_mapper roles '{"name":"ax-roles","protocol":"openid-connect","protocolMapper":"oidc-usermodel-realm-role-mapper","config":{"multivalued":"true","claim.name":"roles","jsonType.label":"String","access.token.claim":"true","id.token.claim":"true","userinfo.token.claim":"true"}}'
add_mapper company_code '{"name":"ax-company-code","protocol":"openid-connect","protocolMapper":"oidc-usermodel-attribute-mapper","config":{"user.attribute":"company_code","claim.name":"company_code","jsonType.label":"String","access.token.claim":"true","id.token.claim":"true","userinfo.token.claim":"true"}}'
add_mapper plant_codes '{"name":"ax-plant-codes","protocol":"openid-connect","protocolMapper":"oidc-usermodel-attribute-mapper","config":{"user.attribute":"plant_codes","claim.name":"plant_codes","jsonType.label":"String","multivalued":"true","aggregate.attrs":"true","access.token.claim":"true","id.token.claim":"true","userinfo.token.claim":"true"}}'

step "3. QMS 분리 사용자"
user_json() {
  printf '{"username":"%s","enabled":true,"emailVerified":true,"firstName":"%s","lastName":"QMS","email":"%s@ax-edp.local","requiredActions":[],"attributes":{"company_code":["%s"],"plant_codes":["%s"]}}' "$1" "$3" "$1" "$COMPANY" "$PLANT"
}
seed_user() {
  local user="$1" role="$2" name="$3" uid role_id payload
  uid=$(kc_get "/users?username=$user&exact=true" | jget 0 id)
  if [ -z "${uid:-}" ]; then
    CODE=$(kc_post '/users' "$(user_json "$user" "$role" "$name")")
    case "$CODE" in 201) ok "사용자 생성 $user" ;; *) ng "사용자 생성 $user" "HTTP $CODE" ;; esac
    uid=$(kc_get "/users?username=$user&exact=true" | jget 0 id)
  else
    CODE=$(kc_put "/users/$uid" "$(user_json "$user" "$role" "$name")")
    case "$CODE" in 200|204) ok "사용자 정규화 $user" ;; *) ng "사용자 정규화 $user" "HTTP $CODE" ;; esac
  fi
  [ -n "${uid:-}" ] || { ng "사용자 조회 $user" "UUID가 없다"; return; }
  CODE=$(kc_put "/users/$uid/reset-password" "{\"type\":\"password\",\"value\":\"$USER_PW\",\"temporary\":false}")
  case "$CODE" in 200|204) ok "비밀번호 설정 $user" ;; *) ng "비밀번호 설정 $user" "HTTP $CODE" ;; esac
  role_id=$(kc_get "/roles/$role" | jget id)
  payload="[{\"id\":\"$role_id\",\"name\":\"$role\"}]"
  CODE=$(kc_post "/users/$uid/role-mappings/realm" "$payload")
  case "$CODE" in 201|204) ok "역할 부여 $user → $role" ;; *) ng "역할 부여 $user" "HTTP $CODE" ;; esac
}
seed_user qms.engineer qms:engineer Engineer
seed_user qms.reviewer qms:reviewer Reviewer
seed_user qms.approver qms:approver Approver
seed_user qms.inspector qms:inspector Inspector
seed_user qms.viewer qms:viewer Viewer
seed_user qms.effectiveness qms:effectiveness-reviewer Effectiveness

step "4. 토큰과 SoD 전제 검증"
issue_token() {
  curl -sS -X POST "$KC/realms/$REALM/protocol/openid-connect/token" \
    -d "client_id=$CLIENT_ID" -d "username=$1" -d "password=$USER_PW" -d grant_type=password -d scope=openid | jget access_token
}
decode_claims() { python3 -c '
import base64, json, sys
token = sys.stdin.read().strip()
payload = token.split(".")[1] + "=" * (-len(token.split(".")[1]) % 4)
claims = json.loads(base64.urlsafe_b64decode(payload))
print("%s|%s|%s" % (claims.get("sub", ""), claims.get("company_code", ""), ",".join(claims.get("roles", []))))
'; }
SUBS=""
for user in qms.engineer qms.reviewer qms.approver; do
  ACCESS_TOKEN=$(issue_token "$user")
  if [ -z "${ACCESS_TOKEN:-}" ]; then
    ng "토큰 발급 $user" "직접 grant를 확인한다"
    continue
  fi
  CLAIMS=$(printf '%s' "$ACCESS_TOKEN" | decode_claims 2>/dev/null)
  SUB=${CLAIMS%%|*}
  REST=${CLAIMS#*|}
  CODE=${REST%%|*}
  ROLES=${REST#*|}
  EXPECTED_ROLE="qms:${user#qms.}"
  case ",$ROLES," in
    *,"$EXPECTED_ROLE",*) HAS_ROLE=1 ;;
    *) HAS_ROLE=0 ;;
  esac
  if [ -n "$SUB" ] && [ "$CODE" = "$COMPANY" ] && [ "$HAS_ROLE" = 1 ]; then
    ok "토큰 클레임 $user"
  else
    ng "토큰 클레임 $user" "sub·company_code·QMS 역할을 확인한다"
  fi
  SUBS="$SUBS $SUB"
done
UNIQUE=$(printf '%s\n' $SUBS | sed '/^$/d' | sort -u | wc -l | tr -d ' ')
if [ "$UNIQUE" = 3 ]; then ok "SoD 전제. 세 sub가 서로 다르다"; else ng "SoD 전제" "고유 sub가 ${UNIQUE}개다"; fi

step "5. 결과"
printf '  OK %s · FAIL %s\n' "$PASS" "$FAIL"
exit "$FAIL"
