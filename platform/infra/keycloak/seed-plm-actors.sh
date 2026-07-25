#!/usr/bin/env bash
# W3-4 선행조건. PLM 완전 직무분리(SoD) 검증용 4-actor를 Keycloak realm에 시드한다.
# 근거. 19 중간점검 §7-5, ADR-022 P-B5, 18 런북 §1-2, 08_IAM_SSO_설계서 §3·§4.2
# 소유자. Claude (Platform Team) — ADR-021 O-2 중앙 자산
#
# 멱등이다. 이미 있는 role·user·client는 건너뛴다. 반복 실행해도 안전하다.
# 개발 전용. 운영 realm에 실행하지 않는다.
set -uo pipefail

KC="${KEYCLOAK_BASE:-http://localhost:8081}"
REALM="${KEYCLOAK_REALM:-ax-enterprise}"
ADMIN="${KEYCLOAK_ADMIN:-admin}"
ADMIN_PW="${KEYCLOAK_ADMIN_PASSWORD:-admin}"
CLIENT_ID="${PLM_TOKEN_CLIENT:-ax-plm-api}"
COMPANY="${PLM_COMPANY_CODE:-1000}"
USER_PW="${PLM_ACTOR_PASSWORD:-plm-dev-1234}"

PASS=0; FAIL=0
ok() { PASS=$((PASS+1)); printf '  OK    %s\n' "$1"; }
ng() { FAIL=$((FAIL+1)); printf '  FAIL  %s :: %s\n' "$1" "$2"; }
step() { printf '\n=== %s ===\n' "$1"; }

need() { command -v "$1" >/dev/null 2>&1 || { echo "필수 도구 없음: $1"; exit 1; }; }
need curl; need python3

jq_get() { python3 -c '
import sys,json
try: d=json.load(sys.stdin)
except Exception: sys.exit(1)
for k in sys.argv[1:]:
    try: d = d[int(k)] if k.lstrip("-").isdigit() else d[k]
    except Exception: sys.exit(1)
print(d)' "$@" 2>/dev/null; }

step "0. Keycloak 관리자 토큰 획득"
TOKEN=$(curl -s -X POST "$KC/realms/master/protocol/openid-connect/token" \
  -d "client_id=admin-cli" -d "username=$ADMIN" -d "password=$ADMIN_PW" \
  -d "grant_type=password" | jq_get access_token)
if [ -z "${TOKEN:-}" ]; then
  ng "관리자 토큰" "Keycloak 미기동이거나 자격증명 불일치. docker compose -f infra/keycloak/docker-compose.yml up -d"
  exit 1
fi
ok "관리자 토큰 획득 ($KC)"

A=(-H "Authorization: Bearer $TOKEN" -H "content-type: application/json")
kc_get()  { curl -s "${A[@]}" "$KC/admin/realms/$REALM$1"; }
kc_post() { curl -s -o /dev/null -w '%{http_code}' -X POST "${A[@]}" "$KC/admin/realms/$REALM$1" -d "$2"; }
kc_put()  { curl -s -o /dev/null -w '%{http_code}' -X PUT  "${A[@]}" "$KC/admin/realms/$REALM$1" -d "$2"; }

step "1. PLM realm 역할 생성"
# 표준 4단계(08 §4.2) + PLM 업무 역할 3종(ADR-017 SoD).
for ROLE in plm:viewer plm:operator plm:supervisor plm:admin plm:engineer plm:reviewer plm:approver; do
  CODE=$(kc_post "/roles" "{\"name\":\"$ROLE\",\"description\":\"AX-PLM $ROLE\"}")
  case "$CODE" in
    201) ok "역할 생성 $ROLE" ;;
    409) ok "역할 존재 $ROLE (건너뜀)" ;;
    *)   ng "역할 $ROLE" "HTTP $CODE" ;;
  esac
done

step "2. 토큰 발급용 클라이언트 $CLIENT_ID"
EXIST=$(kc_get "/clients?clientId=$CLIENT_ID" | python3 -c 'import sys,json;print(len(json.load(sys.stdin)))' 2>/dev/null || echo 0)
if [ "${EXIST:-0}" = "0" ]; then
  CODE=$(kc_post "/clients" "{
    \"clientId\": \"$CLIENT_ID\",
    \"enabled\": true,
    \"publicClient\": true,
    \"directAccessGrantsEnabled\": true,
    \"standardFlowEnabled\": false,
    \"serviceAccountsEnabled\": false,
    \"protocol\": \"openid-connect\",
    \"attributes\": {\"post.logout.redirect.uris\": \"+\"}
  }")
  [ "$CODE" = "201" ] && ok "클라이언트 생성 $CLIENT_ID" || ng "클라이언트 생성" "HTTP $CODE"
else
  ok "클라이언트 존재 $CLIENT_ID (건너뜀)"
fi
CUUID=$(kc_get "/clients?clientId=$CLIENT_ID" | jq_get 0 id)
[ -n "${CUUID:-}" ] && ok "클라이언트 UUID $CUUID" || { ng "클라이언트 조회" "UUID 없음"; exit 1; }

step "3. 프로토콜 매퍼 — @ax/auth parseClaims 필수 클레임"
# packages/auth/src/verify.ts가 요구하는 클레임을 토큰에 싣는다.
#   company_code(필수) · roles(필수, "domain:role" 배열) · plant_codes · sensitivity_clearance
add_mapper() { # $1=name $2=json
  CODE=$(kc_post "/clients/$CUUID/protocol-mappers/models" "$2")
  case "$CODE" in
    201) ok "매퍼 생성 $1" ;;
    409) ok "매퍼 존재 $1 (건너뜀)" ;;
    *)   ng "매퍼 $1" "HTTP $CODE" ;;
  esac
}

add_mapper "roles" '{
  "name":"ax-roles","protocol":"openid-connect",
  "protocolMapper":"oidc-usermodel-realm-role-mapper",
  "config":{"multivalued":"true","claim.name":"roles","jsonType.label":"String",
            "access.token.claim":"true","id.token.claim":"true","userinfo.token.claim":"true"}}'

add_mapper "company_code" '{
  "name":"ax-company-code","protocol":"openid-connect",
  "protocolMapper":"oidc-usermodel-attribute-mapper",
  "config":{"user.attribute":"company_code","claim.name":"company_code","jsonType.label":"String",
            "access.token.claim":"true","id.token.claim":"true","userinfo.token.claim":"true"}}'

add_mapper "plant_codes" '{
  "name":"ax-plant-codes","protocol":"openid-connect",
  "protocolMapper":"oidc-usermodel-attribute-mapper",
  "config":{"user.attribute":"plant_codes","claim.name":"plant_codes","jsonType.label":"String",
            "multivalued":"true","aggregate.attrs":"true",
            "access.token.claim":"true","id.token.claim":"true","userinfo.token.claim":"true"}}'

add_mapper "sensitivity_clearance" '{
  "name":"ax-sensitivity","protocol":"openid-connect",
  "protocolMapper":"oidc-usermodel-attribute-mapper",
  "config":{"user.attribute":"sensitivity_clearance","claim.name":"sensitivity_clearance",
            "jsonType.label":"int","access.token.claim":"true","id.token.claim":"true"}}'

# audience. PLM이 OIDC_AUDIENCE를 설정한 경우에만 검증되므로 기본 포함해 둔다.
add_mapper "audience" "{
  \"name\":\"ax-audience\",\"protocol\":\"openid-connect\",
  \"protocolMapper\":\"oidc-audience-mapper\",
  \"config\":{\"included.client.audience\":\"$CLIENT_ID\",\"access.token.claim\":\"true\"}}"

step "4. 4-actor 사용자 생성"
# SoD 요건. 작성자·제출자·리뷰어·승인자가 서로 달라야 릴리즈된다(ADR-017).
# engineer가 작성·제출을 겸하는 것은 PLM 상태머신이 허용한다. 검토·승인만 분리되면 된다.
seed_user() { # $1=username $2=역할(공백구분) $3=이름
  local U="$1" ROLES="$2" NAME="$3"
  local UID_
  UID_=$(kc_get "/users?username=$U&exact=true" | jq_get 0 id)
  if [ -z "${UID_:-}" ]; then
    CODE=$(kc_post "/users" "{
      \"username\":\"$U\",\"enabled\":true,\"emailVerified\":true,
      \"firstName\":\"$NAME\",\"lastName\":\"PLM\",\"email\":\"$U@ax-edp.local\",
      \"attributes\":{\"company_code\":[\"$COMPANY\"],\"plant_codes\":[\"P1\"],\"sensitivity_clearance\":[\"2\"]},
      \"credentials\":[{\"type\":\"password\",\"value\":\"$USER_PW\",\"temporary\":false}]}")
    [ "$CODE" = "201" ] && ok "사용자 생성 $U" || ng "사용자 생성 $U" "HTTP $CODE"
    UID_=$(kc_get "/users?username=$U&exact=true" | jq_get 0 id)
  else
    ok "사용자 존재 $U (속성·역할만 갱신)"
    kc_put "/users/$UID_" "{
      \"attributes\":{\"company_code\":[\"$COMPANY\"],\"plant_codes\":[\"P1\"],\"sensitivity_clearance\":[\"2\"]}}" >/dev/null
  fi
  [ -z "${UID_:-}" ] && { ng "사용자 조회 $U" "UUID 없음"; return; }

  # realm 역할 부여
  local PAYLOAD="["
  local FIRST=1
  for R in $ROLES; do
    local RID
    RID=$(kc_get "/roles/$R" | jq_get id)
    [ -z "${RID:-}" ] && { ng "역할 조회 $R" "없음"; continue; }
    [ $FIRST -eq 0 ] && PAYLOAD="$PAYLOAD,"
    PAYLOAD="$PAYLOAD{\"id\":\"$RID\",\"name\":\"$R\"}"
    FIRST=0
  done
  PAYLOAD="$PAYLOAD]"
  CODE=$(kc_post "/users/$UID_/role-mappings/realm" "$PAYLOAD")
  case "$CODE" in
    204|201) ok "역할 부여 $U → $ROLES" ;;
    *)       ng "역할 부여 $U" "HTTP $CODE" ;;
  esac
}

seed_user "plm.engineer" "plm:engineer plm:operator" "Engineer"
seed_user "plm.reviewer" "plm:reviewer plm:viewer"   "Reviewer"
seed_user "plm.approver" "plm:approver plm:supervisor" "Approver"

step "5. 토큰 발급 검증 (Direct Access Grant)"
issue() { # $1=username → stdout: access_token
  curl -s -X POST "$KC/realms/$REALM/protocol/openid-connect/token" \
    -d "client_id=$CLIENT_ID" -d "username=$1" -d "password=$USER_PW" \
    -d "grant_type=password" -d "scope=openid" | jq_get access_token
}
decode_roles() { python3 -c '
import sys,json,base64
t=sys.stdin.read().strip()
if not t: sys.exit(1)
p=t.split(".")[1]; p+="="*(-len(p)%4)
d=json.loads(base64.urlsafe_b64decode(p))
print(",".join(d.get("roles",[])), "| company_code=", d.get("company_code"))'; }

for U in plm.engineer plm.reviewer plm.approver; do
  T=$(issue "$U")
  if [ -n "${T:-}" ]; then
    CLAIMS=$(printf '%s' "$T" | decode_roles 2>/dev/null)
    ok "$U 토큰 발급 — $CLAIMS"
  else
    ng "$U 토큰 발급" "Direct Access Grant 실패. 클라이언트 directAccessGrantsEnabled 확인"
  fi
done

step "6. 결과"
printf '  OK %s · FAIL %s\n\n' "$PASS" "$FAIL"
if [ "$FAIL" = 0 ]; then
  cat <<EOF
  W3-4 실행 준비 완료. 다음을 실행한다.

    export KEYCLOAK_BASE=$KC
    export KEYCLOAK_REALM=$REALM
    export PLM_TOKEN_CLIENT=$CLIENT_ID
    export PLM_ACTOR_PASSWORD=$USER_PW

    # PLM은 반드시 oidc 모드로 기동한다 (P-B5 무우회 요건)
    AUTH_MODE=oidc OIDC_ISSUER=$KC/realms/$REALM ./wave3-plm-run.sh

    # 별도 터미널
    ./wave3-e2e-plm-mes.sh
EOF
else
  echo "  실패 항목을 해소한 뒤 재실행한다."
fi
exit "$FAIL"
