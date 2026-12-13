#!/usr/bin/env bash
# B-02 / H-08 QMS↔PLM 서비스 계정 시드.
# QMS가 PLM 기준정보(제품·리비전·EBOM)를 읽기 전용으로 조회하는 confidential client_credentials 계정을 시드한다.
# 발급 토큰 클레임: sub · roles(["plm:viewer"]) · company_code(=1000) · site_ids(선택, DEC-QP-001 호환).
# 멱등이다. 개발 전용(운영 realm 금지).
set -uo pipefail

KC="${KEYCLOAK_BASE:-http://localhost:8081}"
REALM="${KEYCLOAK_REALM:-ax-enterprise}"
ADMIN="${KEYCLOAK_ADMIN:-admin}"
ADMIN_PW="${KEYCLOAK_ADMIN_PASSWORD:-admin}"
CLIENT_ID="${QMS_PLM_CLIENT:-svc-qms-plm}"
CLIENT_ROLE="${QMS_PLM_ROLE:-plm:viewer}"
COMPANY="${PLM_COMPANY_CODE:-1000}"
SITE_IDS="${QMS_PLM_SITE_IDS:-}"
PLM_BASE="${PLM_BASE:-http://localhost:4040}"

PASS=0; FAIL=0
ok() { PASS=$((PASS+1)); printf '  OK    %s\n' "$1"; }
ng() { FAIL=$((FAIL+1)); printf '  FAIL  %s :: %s\n' "$1" "$2"; }
inf() { printf '  ..    %s\n' "$1"; }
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

step "0. Keycloak 관리자 토큰"
TOKEN=$(curl -s -X POST "$KC/realms/master/protocol/openid-connect/token" \
  -d "client_id=admin-cli" -d "username=$ADMIN" -d "password=$ADMIN_PW" \
  -d "grant_type=password" | jq_get access_token)
if [ -z "${TOKEN:-}" ]; then
  ng "관리자 토큰" "Keycloak 미기동/자격 불일치"
  exit 1
fi
ok "관리자 토큰 ($KC)"

A=(-H "Authorization: Bearer $TOKEN" -H "content-type: application/json")
kc_get()  { curl -s "${A[@]}" "$KC/admin/realms/$REALM$1"; }
kc_post() { curl -s -o /dev/null -w '%{http_code}' -X POST "${A[@]}" "$KC/admin/realms/$REALM$1" -d "$2"; }
kc_put()  { curl -s -o /dev/null -w '%{http_code}' -X PUT  "${A[@]}" "$KC/admin/realms/$REALM$1" -d "$2"; }

step "1. 사용자 프로필 — unmanaged 속성 허용"
PROFILE=$(kc_get "/users/profile")
if [ -n "$PROFILE" ]; then
  NEWPROFILE=$(printf '%s' "$PROFILE" | python3 -c '
import sys,json
p=json.load(sys.stdin); p["unmanagedAttributePolicy"]="ENABLED"; print(json.dumps(p))')
  CODE=$(kc_put "/users/profile" "$NEWPROFILE")
  case "$CODE" in 200|204) ok "unmanagedAttributePolicy=ENABLED" ;; *) ng "프로필 갱신" "HTTP $CODE" ;; esac
else
  inf "프로필 API 없음(KC<24) — 생략"
fi

step "2. 최소권한 역할 $CLIENT_ROLE"
CODE=$(kc_post "/roles" "{\"name\":\"$CLIENT_ROLE\",\"description\":\"PLM read-only viewer role for QMS service client\"}")
case "$CODE" in
  201) ok "역할 생성 $CLIENT_ROLE" ;;
  409) ok "역할 존재 $CLIENT_ROLE (건너뜀)" ;;
  *)   ng "역할 $CLIENT_ROLE" "HTTP $CODE" ;;
esac

step "3. confidential client $CLIENT_ID (client_credentials 전용)"
EXIST=$(kc_get "/clients?clientId=$CLIENT_ID" | python3 -c 'import sys,json;print(len(json.load(sys.stdin)))' 2>/dev/null || echo 0)
if [ "${EXIST:-0}" = "0" ]; then
  CODE=$(kc_post "/clients" "{
    \"clientId\": \"$CLIENT_ID\",
    \"enabled\": true,
    \"publicClient\": false,
    \"serviceAccountsEnabled\": true,
    \"standardFlowEnabled\": false,
    \"directAccessGrantsEnabled\": false,
    \"protocol\": \"openid-connect\"
  }")
  [ "$CODE" = "201" ] && ok "클라이언트 생성 $CLIENT_ID" || ng "클라이언트 생성" "HTTP $CODE"
else
  ok "클라이언트 존재 $CLIENT_ID (설정 재확인)"
fi
CUUID=$(kc_get "/clients?clientId=$CLIENT_ID" | jq_get 0 id)
[ -n "${CUUID:-}" ] && ok "클라이언트 UUID $CUUID" || { ng "클라이언트 조회" "UUID 없음"; exit 1; }

CCFG=$(kc_get "/clients/$CUUID")
FIXED=$(printf '%s' "$CCFG" | python3 -c '
import sys,json
c=json.load(sys.stdin)
c["publicClient"]=False
c["serviceAccountsEnabled"]=True
c["standardFlowEnabled"]=False
c["directAccessGrantsEnabled"]=False
c["enabled"]=True
print(json.dumps(c))')
CODE=$(kc_put "/clients/$CUUID" "$FIXED")
case "$CODE" in 200|204) ok "client_credentials 전용 보정" ;; *) ng "클라이언트 보정" "HTTP $CODE" ;; esac

step "4. 프로토콜 매퍼 — sub · roles · company_code · site_ids"
add_mapper() {
  CODE=$(kc_post "/clients/$CUUID/protocol-mappers/models" "$2")
  case "$CODE" in
    201) ok "매퍼 생성 $1" ;;
    409) ok "매퍼 존재 $1 (건너뜀)" ;;
    *)   ng "매퍼 $1" "HTTP $CODE" ;;
  esac
}
add_mapper "sub" '{
  "name":"ax-sub","protocol":"openid-connect",
  "protocolMapper":"oidc-usermodel-property-mapper",
  "config":{"user.attribute":"id","claim.name":"sub","jsonType.label":"String",
            "access.token.claim":"true","id.token.claim":"true","userinfo.token.claim":"true"}}'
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
add_mapper "site_ids" '{
  "name":"ax-site-ids","protocol":"openid-connect",
  "protocolMapper":"oidc-usermodel-attribute-mapper",
  "config":{"user.attribute":"site_ids","claim.name":"site_ids","jsonType.label":"String",
            "multivalued":"true","aggregate.attrs":"true",
            "access.token.claim":"true","id.token.claim":"true"}}'

step "5. 서비스계정 유저 — company_code·site_ids 속성 + $CLIENT_ROLE 역할"
SAUID=$(kc_get "/clients/$CUUID/service-account-user" | jq_get id)
[ -n "${SAUID:-}" ] && ok "서비스계정 유저 $SAUID" || { ng "서비스계정 유저" "조회 실패"; exit 1; }

SAREP=$(kc_get "/users/$SAUID")
SAFIXED=$(printf '%s' "$SAREP" | COMPANY="$COMPANY" SITE_IDS="$SITE_IDS" python3 -c '
import sys,json,os
u=json.load(sys.stdin)
u.setdefault("attributes",{})
u["attributes"]["company_code"]=[os.environ["COMPANY"]]
sites=[s.strip() for s in os.environ.get("SITE_IDS","").split(",") if s.strip()]
if sites:
    u["attributes"]["site_ids"]=sites
u["requiredActions"]=[]
print(json.dumps(u))')
CODE=$(kc_put "/users/$SAUID" "$SAFIXED")
case "$CODE" in 200|204) ok "서비스계정 속성 company_code=$COMPANY" ;; *) ng "서비스계정 속성" "HTTP $CODE" ;; esac

RID=$(kc_get "/roles/$CLIENT_ROLE" | jq_get id)
if [ -n "${RID:-}" ]; then
  CODE=$(kc_post "/users/$SAUID/role-mappings/realm" "[{\"id\":\"$RID\",\"name\":\"$CLIENT_ROLE\"}]")
  case "$CODE" in 204|201) ok "역할 부여 서비스계정 → $CLIENT_ROLE" ;; *) ng "역할 부여" "HTTP $CODE" ;; esac
else
  ng "역할 조회 $CLIENT_ROLE" "없음"
fi

step "6. client_credentials 토큰 발급 + 클레임 검증"
SECRET=$(kc_get "/clients/$CUUID/client-secret" | jq_get value)
if [ -z "${SECRET:-}" ]; then
  SECRET=$(curl -s -X POST "${A[@]}" "$KC/admin/realms/$REALM/clients/$CUUID/client-secret" | jq_get value)
fi
[ -n "${SECRET:-}" ] && ok "client secret 취득(길이 ${#SECRET})" || ng "client secret" "취득 실패"

CC_RESP=$(curl -s -X POST "$KC/realms/$REALM/protocol/openid-connect/token" \
  -d "grant_type=client_credentials" -d "client_id=$CLIENT_ID" -d "client_secret=$SECRET")
AT=$(printf '%s' "$CC_RESP" | jq_get access_token)
if [ -z "${AT:-}" ]; then
  ng "토큰 발급" "$(printf '%s' "$CC_RESP" | head -c 300)"
else
  CLAIMS=$(printf '%s' "$AT" | python3 -c '
import sys,json,base64
t=sys.stdin.read().strip(); p=t.split(".")[1]; p+="="*(-len(p)%4)
d=json.loads(base64.urlsafe_b64decode(p))
print("sub=%s roles=[%s] company_code=%s azp=%s" % (
  d.get("sub"), ",".join(d.get("roles",[])), d.get("company_code"), d.get("azp")))')
  case "$CLAIMS" in
    *"sub=None"*)          ng "클레임 sub" "누락. $CLAIMS" ;;
    *"company_code=None"*) ng "클레임 company_code" "누락. $CLAIMS" ;;
    *"$CLIENT_ROLE"*)      ok "토큰 클레임 정상 — $CLAIMS" ;;
    *)                     ng "클레임 roles" "$CLIENT_ROLE 없음. $CLAIMS" ;;
  esac
fi

step "7. PLM 라이브 읽기 검증 ($PLM_BASE)"
if [ -n "${AT:-}" ]; then
  HC=$(curl -s -o /dev/null -w '%{http_code}' "$PLM_BASE/api/v1/products?size=1" -H "Authorization: Bearer $AT")
  case "$HC" in
    200) ok "PLM 읽기 통과 — HTTP 200" ;;
    000) inf "PLM 미기동($PLM_BASE) — 라이브 검사 생략" ;;
    *)   ng "PLM 읽기" "HTTP $HC" ;;
  esac
fi

printf '\n  OK %s · FAIL %s\n' "$PASS" "$FAIL"
exit "$FAIL"
