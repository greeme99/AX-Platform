#!/usr/bin/env bash
# R-2 선행 IAM 기준선. PLM→MDM 위임 릴레이용 서비스계정(OIDC client_credentials)을 시드한다.
# 정본. 27_PLM_릴레이_서비스계정_기준선_v1.md. 소유자. Claude (Platform Team) — ADR-021 O-2 중앙 IAM 자산.
#
# 왜 서비스계정인가. 릴레이가 정적 Bearer나 사람 사용자 토큰을 저장하면 IAM 기준(08 §3) 위반이다.
# confidential client + client_credentials 로 릴레이가 자기 신원으로 단명 토큰을 발급받는다.
#
# 발급 토큰 클레임(=@ax/auth parseClaims 요건). sub · roles(["svc:plm-relay"]) · company_code(=1000).
# 역할 svc:plm-relay 는 위임 엔드포인트 전용 최소권한이다. 일반 mdm 쓰기 가드(operator 이상)를
# 통과하지 못하므로 릴레이는 POST /items 등 다른 MDM 쓰기 라우트를 호출할 수 없다.
#
# 멱등이다. 이미 있는 role·client·mapper·role-mapping 은 건너뛴다. 개발 전용(운영 realm 금지).
set -uo pipefail

KC="${KEYCLOAK_BASE:-http://localhost:8081}"
REALM="${KEYCLOAK_REALM:-ax-enterprise}"
ADMIN="${KEYCLOAK_ADMIN:-admin}"
ADMIN_PW="${KEYCLOAK_ADMIN_PASSWORD:-admin}"
RELAY_CLIENT="${PLM_RELAY_CLIENT:-svc-plm-relay}"
RELAY_ROLE="${PLM_RELAY_ROLE:-svc:plm-relay}"
COMPANY="${PLM_COMPANY_CODE:-1000}"
PLANT="${PLM_PLANT_CODE:-P100}"
MDM_BASE="${MDM_BASE:-http://localhost:4010}"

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
  ng "관리자 토큰" "Keycloak 미기동/자격 불일치. docker compose -f infra/keycloak/docker-compose.yml up -d"
  exit 1
fi
ok "관리자 토큰 ($KC)"

A=(-H "Authorization: Bearer $TOKEN" -H "content-type: application/json")
kc_get()  { curl -s "${A[@]}" "$KC/admin/realms/$REALM$1"; }
kc_post() { curl -s -o /dev/null -w '%{http_code}' -X POST "${A[@]}" "$KC/admin/realms/$REALM$1" -d "$2"; }
kc_put()  { curl -s -o /dev/null -w '%{http_code}' -X PUT  "${A[@]}" "$KC/admin/realms/$REALM$1" -d "$2"; }

step "1. 사용자 프로필 — 미선언(unmanaged) 속성 허용"
# 서비스계정 유저도 company_code 속성을 저장해야 한다. actor 시드와 동일 이유(KC24 기본 차단).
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

step "2. 전용 역할 $RELAY_ROLE"
CODE=$(kc_post "/roles" "{\"name\":\"$RELAY_ROLE\",\"description\":\"PLM→MDM 위임 릴레이 서비스계정 전용 최소권한\"}")
case "$CODE" in
  201) ok "역할 생성 $RELAY_ROLE" ;;
  409) ok "역할 존재 $RELAY_ROLE (건너뜀)" ;;
  *)   ng "역할 $RELAY_ROLE" "HTTP $CODE" ;;
esac

step "3. confidential client $RELAY_CLIENT (client_credentials 전용)"
EXIST=$(kc_get "/clients?clientId=$RELAY_CLIENT" | python3 -c 'import sys,json;print(len(json.load(sys.stdin)))' 2>/dev/null || echo 0)
if [ "${EXIST:-0}" = "0" ]; then
  CODE=$(kc_post "/clients" "{
    \"clientId\": \"$RELAY_CLIENT\",
    \"enabled\": true,
    \"publicClient\": false,
    \"serviceAccountsEnabled\": true,
    \"standardFlowEnabled\": false,
    \"directAccessGrantsEnabled\": false,
    \"protocol\": \"openid-connect\"
  }")
  [ "$CODE" = "201" ] && ok "클라이언트 생성 $RELAY_CLIENT" || ng "클라이언트 생성" "HTTP $CODE"
else
  ok "클라이언트 존재 $RELAY_CLIENT (설정 재확인)"
fi
CUUID=$(kc_get "/clients?clientId=$RELAY_CLIENT" | jq_get 0 id)
[ -n "${CUUID:-}" ] && ok "클라이언트 UUID $CUUID" || { ng "클라이언트 조회" "UUID 없음"; exit 1; }

# 멱등 보정. 기존 클라이언트가 public이거나 service account가 꺼져 있을 수 있다.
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

step "4. 프로토콜 매퍼 — parseClaims 필수 클레임 (actor 시드와 동일)"
add_mapper() { # $1=name $2=json
  CODE=$(kc_post "/clients/$CUUID/protocol-mappers/models" "$2")
  case "$CODE" in
    201) ok "매퍼 생성 $1" ;;
    409) ok "매퍼 존재 $1 (건너뜀)" ;;
    *)   ng "매퍼 $1" "HTTP $CODE" ;;
  esac
}
# sub. KC24+ 는 sub를 basic 스코프 매퍼로 옮겨 API 생성 클라이언트엔 빠진다. id→sub로 복원.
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

step "5. 서비스계정 유저 — 회사 클레임 속성 + 전용 역할"
SAUID=$(kc_get "/clients/$CUUID/service-account-user" | jq_get id)
[ -n "${SAUID:-}" ] && ok "서비스계정 유저 $SAUID" || { ng "서비스계정 유저" "조회 실패(serviceAccountsEnabled 확인)"; exit 1; }

SAREP=$(kc_get "/users/$SAUID")
SAFIXED=$(printf '%s' "$SAREP" | COMPANY="$COMPANY" PLANT="$PLANT" python3 -c '
import sys,json,os
u=json.load(sys.stdin)
u.setdefault("attributes",{})
u["attributes"]["company_code"]=[os.environ["COMPANY"]]
u["attributes"]["plant_codes"]=[os.environ["PLANT"]]
u["attributes"]["sensitivity_clearance"]=["2"]
u["requiredActions"]=[]
print(json.dumps(u))')
CODE=$(kc_put "/users/$SAUID" "$SAFIXED")
case "$CODE" in 200|204) ok "서비스계정 속성 company_code=$COMPANY plant=$PLANT" ;; *) ng "서비스계정 속성" "HTTP $CODE" ;; esac

# 전용 역할 부여(realm role)
RID=$(kc_get "/roles/$RELAY_ROLE" | jq_get id)
if [ -n "${RID:-}" ]; then
  CODE=$(kc_post "/users/$SAUID/role-mappings/realm" "[{\"id\":\"$RID\",\"name\":\"$RELAY_ROLE\"}]")
  case "$CODE" in 204|201) ok "역할 부여 서비스계정 → $RELAY_ROLE" ;; *) ng "역할 부여" "HTTP $CODE" ;; esac
else
  ng "역할 조회 $RELAY_ROLE" "없음"
fi

step "6. client secret 취득"
SECRET=$(kc_get "/clients/$CUUID/client-secret" | jq_get value)
if [ -z "${SECRET:-}" ]; then
  SECRET=$(curl -s -X POST "${A[@]}" "$KC/admin/realms/$REALM/clients/$CUUID/client-secret" | jq_get value)
fi
[ -n "${SECRET:-}" ] && ok "client secret 취득(길이 ${#SECRET})" || ng "client secret" "취득 실패"

step "7. client_credentials 토큰 발급 + 클레임 검증"
CC_RESP=$(curl -s -X POST "$KC/realms/$REALM/protocol/openid-connect/token" \
  -d "grant_type=client_credentials" -d "client_id=$RELAY_CLIENT" -d "client_secret=$SECRET")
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
    *"sub=None"*)         ng "클레임 sub" "sub 누락 — §4 sub 매퍼 확인. $CLAIMS" ;;
    *"company_code=None"*) ng "클레임 company_code" "누락 — §5 속성/§4 매퍼 확인. $CLAIMS" ;;
    *"$RELAY_ROLE"*)      ok "토큰 클레임 정상 — $CLAIMS" ;;
    *)                    ng "클레임 roles" "$RELAY_ROLE 없음 — §5 역할부여 확인. $CLAIMS" ;;
  esac
fi

step "8. MDM 라이브 인가 게이트 ($MDM_BASE)"
# 유효 토큰 + 빈 바디. 가드 통과 시 DTO 검증 400(또는 멱등키 400). 401/403이면 인증/인가 실패.
if [ -n "${AT:-}" ]; then
  HC=$(curl -s -o /dev/null -w '%{http_code}' -X POST \
    "$MDM_BASE/api/v1/internal/plm/item-projection" \
    -H "Authorization: Bearer $AT" -H "content-type: application/json" \
    -H "Idempotency-Key: $(python3 -c 'import uuid;print(uuid.uuid4())')" -d '{}')
  case "$HC" in
    400|422|409|200) ok "인가 통과 — HTTP $HC (가드·RBAC OK, 바디 검증 단계 도달)" ;;
    401)             ng "인가" "401 — 토큰 검증 실패(MDM AX_OIDC_ISSUER/JWKS 확인)" ;;
    403)             ng "인가" "403 — 역할 불일치($RELAY_ROLE 가 @AllowRoles에 있는지/토큰 roles 확인)" ;;
    000)             ng "MDM 연결" "MDM 4010 미기동 — ./wave-mdm-run.sh 먼저" ;;
    *)               ng "인가" "예상외 HTTP $HC" ;;
  esac
else
  inf "토큰이 없어 게이트 생략"
fi

step "9. 결과 · env 주입 계약"
printf '  OK %s · FAIL %s\n' "$PASS" "$FAIL"
if [ "$FAIL" = 0 ]; then
  cat <<EOF

  ✅ 기준선 준비 완료. PLM 릴레이(Codex 소유 apps/plm)는 아래 env로 client_credentials 토큰을 발급해 붙인다.
     정적 Bearer·사용자 토큰 저장 금지. 토큰은 exp - 30s 까지만 캐시한다.

    # --- R-2 릴레이 인증(비밀은 dev 한정 .env.dev, 운영은 시크릿 스토어) ---
    MDM_RELAY_TOKEN_URL=$KC/realms/$REALM/protocol/openid-connect/token
    MDM_RELAY_CLIENT_ID=$RELAY_CLIENT
    MDM_RELAY_CLIENT_SECRET=$SECRET
    # --- R-2 위임 대상(문서 24 R-2-2) ---
    OUTBOX_HTTP_MDM_ITEM_PROJECTION_URL=$MDM_BASE/api/v1/internal/plm/item-projection

  토큰 발급 예(참고):
    curl -s -X POST "\$MDM_RELAY_TOKEN_URL" \\
      -d grant_type=client_credentials \\
      -d client_id="\$MDM_RELAY_CLIENT_ID" \\
      -d client_secret="\$MDM_RELAY_CLIENT_SECRET" | python3 -c 'import sys,json;print(json.load(sys.stdin)["access_token"])'
EOF
else
  echo "  실패 항목을 해소한 뒤 재실행한다. 위 진단을 먼저 읽는다."
fi
exit "$FAIL"
