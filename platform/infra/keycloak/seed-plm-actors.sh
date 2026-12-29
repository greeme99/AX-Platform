#!/usr/bin/env bash
# W3-4 선행조건. PLM 완전 직무분리(SoD) 검증용 4-actor를 Keycloak realm에 시드한다.
# 근거. 19 중간점검 §7-5, ADR-022 P-B5, 18 런북 §1-2, 08_IAM_SSO_설계서 §3·§4.2
# 소유자. Claude (Platform Team) — ADR-021 O-2 중앙 자산
#
# v3 (2026-07-25) — 사용자 재실행에서 access token에 sub가 빠지는 4번째 KC24 함정을 추가 해소.
#   증상. grant는 성공하고 roles·company_code는 나오는데 sub=None → PLM이 401.
#   원인. KC 24+ 는 sub를 basic 클라이언트 스코프 매퍼로 옮겼는데 API로 만든 클라이언트엔 미부착.
#   조치. §5에 sub 매퍼(user.attribute=id → claim sub)를 직접 추가했다.
#
# v2 (2026-07-25) — Codex 2026-07-25 16:41 재현에서 드러난 시드 결함 3건을 해소했다.
#   증상. Direct Access Grant 3건이 invalid_grant "Account is not fully set up",
#         관리자 API상 계정은 enabled·requiredActions=[] 인데 attributes가 비어 있었다.
#   원인.
#     (1) Keycloak 24+ 는 Declarative User Profile을 기본 사용하고
#         **미선언(unmanaged) 속성을 기본 차단**한다. Admin API로 보낸
#         company_code·plant_codes·sensitivity_clearance가 조용히 버려졌다.
#         @ax/auth parseClaims는 company_code가 없으면 INVALID_CLAIMS이므로
#         토큰이 발급돼도 PLM이 401을 낸다.
#     (2) VERIFY_PROFILE 은 **동적 평가 필수 액션**이라 사용자 표현(requiredActions)에
#         나타나지 않는다. 프로필이 불완전하면 direct grant가
#         "Account is not fully set up"으로 거부된다. 관리자 API만 보면 원인이 안 보인다.
#     (3) 사용자 생성 시 credentials 배열만으로는 UPDATE_PASSWORD 잔존 가능성이 남는다.
#   조치.
#     §1 unmanagedAttributePolicy=ENABLED · §2 필수 액션 무력화(dev) ·
#     §6 reset-password 명시 호출 · §7 속성 영속 검증 · §8 grant 실패 시 원본 오류 출력.
#
# 멱등이다. 이미 있는 role·user·client는 건너뛴다. 반복 실행해도 안전하다.
# 개발 전용. 운영 realm에 실행하지 않는다(§2가 보안 통제를 낮춘다).
set -uo pipefail

KC="${KEYCLOAK_BASE:-http://localhost:8081}"
REALM="${KEYCLOAK_REALM:-ax-enterprise}"
ADMIN="${KEYCLOAK_ADMIN:-admin}"
ADMIN_PW="${KEYCLOAK_ADMIN_PASSWORD:-admin}"
CLIENT_ID="${PLM_TOKEN_CLIENT:-ax-plm-api}"
COMPANY="${PLM_COMPANY_CODE:-AX}"
PLANT="${PLM_PLANT_CODE:-P100}"
USER_PW="${PLM_ACTOR_PASSWORD:?Set PLM_ACTOR_PASSWORD}"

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

step "1. 사용자 프로필 — 미선언(unmanaged) 속성 허용"
# 이것이 v1 실패의 1차 원인이다. Keycloak 24+ 기본값(DISABLED)에서는 Admin API로 보낸
# company_code·plant_codes·sensitivity_clearance가 저장되지 않고 조용히 버려진다.
PROFILE=$(kc_get "/users/profile")
if [ -z "$PROFILE" ]; then
  ng "사용자 프로필 조회" "/users/profile 응답 없음. Keycloak 버전이 24 미만이면 이 단계는 생략해도 된다"
else
  CURRENT=$(printf '%s' "$PROFILE" | jq_get unmanagedAttributePolicy)
  inf "현재 unmanagedAttributePolicy = ${CURRENT:-<미설정(=차단)>}"
  NEWPROFILE=$(printf '%s' "$PROFILE" | python3 -c '
import sys, json
p = json.load(sys.stdin)
p["unmanagedAttributePolicy"] = "ENABLED"
print(json.dumps(p))')
  CODE=$(kc_put "/users/profile" "$NEWPROFILE")
  case "$CODE" in
    200|204) ok "unmanagedAttributePolicy = ENABLED 적용" ;;
    *)       ng "사용자 프로필 갱신" "HTTP $CODE" ;;
  esac
fi

step "2. 필수 액션 무력화 (dev 전용)"
# VERIFY_PROFILE은 동적 평가라 사용자 requiredActions에 나타나지 않으면서도
# direct grant를 "Account is not fully set up"으로 거부한다. v1 실패의 2차 원인이다.
disable_action() { # $1=alias
  local CUR
  CUR=$(kc_get "/authentication/required-actions/$1")
  if [ -z "$CUR" ] || [ "$CUR" = "{}" ]; then
    inf "필수 액션 $1 미등록 (건너뜀)"
    return
  fi
  local NEW
  NEW=$(printf '%s' "$CUR" | python3 -c '
import sys, json
d = json.load(sys.stdin)
d["enabled"] = False
d["defaultAction"] = False
print(json.dumps(d))')
  local CODE
  CODE=$(kc_put "/authentication/required-actions/$1" "$NEW")
  case "$CODE" in
    200|204) ok "필수 액션 비활성 $1" ;;
    *)       ng "필수 액션 $1" "HTTP $CODE" ;;
  esac
}
for ACT in VERIFY_PROFILE UPDATE_PROFILE VERIFY_EMAIL UPDATE_PASSWORD CONFIGURE_TOTP delete_account TERMS_AND_CONDITIONS; do
  disable_action "$ACT"
done

step "3. PLM realm 역할 생성"
# 표준 4단계(08 §4.2) + PLM 업무 역할 3종(ADR-017 SoD).
for ROLE in plm:viewer plm:operator plm:supervisor plm:admin plm:engineer plm:reviewer plm:approver; do
  CODE=$(kc_post "/roles" "{\"name\":\"$ROLE\",\"description\":\"AX-PLM $ROLE\"}")
  case "$CODE" in
    201) ok "역할 생성 $ROLE" ;;
    409) ok "역할 존재 $ROLE (건너뜀)" ;;
    *)   ng "역할 $ROLE" "HTTP $CODE" ;;
  esac
done

step "4. 토큰 발급용 클라이언트 $CLIENT_ID"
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
  ok "클라이언트 존재 $CLIENT_ID (설정 재확인)"
fi
CUUID=$(kc_get "/clients?clientId=$CLIENT_ID" | jq_get 0 id)
[ -n "${CUUID:-}" ] && ok "클라이언트 UUID $CUUID" || { ng "클라이언트 조회" "UUID 없음"; exit 1; }

# 기존 클라이언트가 direct grant 비활성일 수 있다. 멱등하게 보정한다.
CCFG=$(kc_get "/clients/$CUUID")
FIXED=$(printf '%s' "$CCFG" | python3 -c '
import sys, json
c = json.load(sys.stdin)
c["directAccessGrantsEnabled"] = True
c["enabled"] = True
c["publicClient"] = True
print(json.dumps(c))')
CODE=$(kc_put "/clients/$CUUID" "$FIXED")
case "$CODE" in
  200|204) ok "directAccessGrantsEnabled=true 보정" ;;
  *)       ng "클라이언트 보정" "HTTP $CODE" ;;
esac

step "5. 프로토콜 매퍼 — @ax/auth parseClaims 필수 클레임"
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

# sub. Keycloak 24+ 는 sub를 basic 클라이언트 스코프의 매퍼로 옮겼다. API로 만든 클라이언트는
# basic 스코프가 안 붙어 access token에 sub가 빠진다. @ax/auth parseClaims는 sub 부재 시
# INVALID_CLAIMS라 PLM이 모든 요청을 401로 막는다. 사용자 id 속성을 sub로 직접 매핑해 복원한다.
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

# audience. PLM이 OIDC_AUDIENCE를 설정한 경우에만 검증되므로 기본 포함해 둔다.
add_mapper "audience" "{
  \"name\":\"ax-audience\",\"protocol\":\"openid-connect\",
  \"protocolMapper\":\"oidc-audience-mapper\",
  \"config\":{\"included.client.audience\":\"$CLIENT_ID\",\"access.token.claim\":\"true\"}}"

step "6. 4-actor 사용자 생성·정규화"
# SoD 요건. 검토자와 승인자가 작성자·제출자와 달라야 릴리즈된다(ADR-017 product-revision.policy).
# engineer가 작성·제출을 겸하는 것은 상태머신이 허용한다.
USER_JSON() { # $1=username $2=firstName
cat <<JSON
{
  "username":"$1","enabled":true,"emailVerified":true,
  "firstName":"$2","lastName":"PLM","email":"$1@ax-edp.local",
  "requiredActions":[],
  "attributes":{
    "company_code":["$COMPANY"],
    "plant_codes":["$PLANT"],
    "sensitivity_clearance":["2"]
  }
}
JSON
}

seed_user() { # $1=username $2=역할(공백구분) $3=firstName
  local U="$1" ROLES="$2" NAME="$3" UID_ CODE
  UID_=$(kc_get "/users?username=$U&exact=true" | jq_get 0 id)
  if [ -z "${UID_:-}" ]; then
    CODE=$(kc_post "/users" "$(USER_JSON "$U" "$NAME")")
    [ "$CODE" = "201" ] && ok "사용자 생성 $U" || ng "사용자 생성 $U" "HTTP $CODE"
    UID_=$(kc_get "/users?username=$U&exact=true" | jq_get 0 id)
  else
    CODE=$(kc_put "/users/$UID_" "$(USER_JSON "$U" "$NAME")")
    case "$CODE" in
      200|204) ok "사용자 정규화 $U (속성·requiredActions 재적용)" ;;
      *)       ng "사용자 정규화 $U" "HTTP $CODE" ;;
    esac
  fi
  [ -z "${UID_:-}" ] && { ng "사용자 조회 $U" "UUID 없음"; return; }

  # 비밀번호는 생성 페이로드에 의존하지 않고 명시적으로 재설정한다(temporary=false).
  # UPDATE_PASSWORD 잔존을 확실히 없앤다. v1 실패의 3차 원인 차단.
  CODE=$(kc_put "/users/$UID_/reset-password" "{\"type\":\"password\",\"value\":\"$USER_PW\",\"temporary\":false}")
  case "$CODE" in
    200|204) ok "비밀번호 설정 $U (temporary=false)" ;;
    *)       ng "비밀번호 설정 $U" "HTTP $CODE" ;;
  esac

  # realm 역할 부여
  local PAYLOAD="[" FIRST=1 RID
  for R in $ROLES; do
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

seed_user "plm.engineer" "plm:engineer plm:operator"   "Engineer"
seed_user "plm.reviewer" "plm:reviewer plm:viewer"     "Reviewer"
seed_user "plm.approver" "plm:approver plm:supervisor" "Approver"

step "7. 속성 영속 검증 (v1 결함 재발 방지)"
# 저장을 시도한 것과 실제로 저장된 것을 구분한다. §1이 실패하면 여기서 잡힌다.
for U in plm.engineer plm.reviewer plm.approver; do
  UREP=$(kc_get "/users?username=$U&exact=true")
  CC=$(printf '%s' "$UREP" | jq_get 0 attributes company_code 0)
  RA=$(printf '%s' "$UREP" | python3 -c '
import sys,json
try: d=json.load(sys.stdin)[0]
except Exception: sys.exit(1)
print(",".join(d.get("requiredActions") or []) or "-")' 2>/dev/null)
  if [ -n "${CC:-}" ]; then
    ok "$U 속성 영속 company_code=$CC · requiredActions=${RA:--}"
  else
    ng "$U 속성 영속" "company_code가 저장되지 않았다. §1 unmanagedAttributePolicy를 확인한다"
  fi
done

step "8. 토큰 발급 검증 (Direct Access Grant)"
issue_raw() { # $1=username → 원본 응답
  curl -s -X POST "$KC/realms/$REALM/protocol/openid-connect/token" \
    -d "client_id=$CLIENT_ID" -d "username=$1" -d "password=$USER_PW" \
    -d "grant_type=password" -d "scope=openid"
}
decode() { python3 -c '
import sys,json,base64
t=sys.stdin.read().strip()
if not t: sys.exit(1)
p=t.split(".")[1]; p+="="*(-len(p)%4)
d=json.loads(base64.urlsafe_b64decode(p))
print("sub=%s roles=[%s] company_code=%s plant_codes=%s" % (
    d.get("sub"), ",".join(d.get("roles",[])), d.get("company_code"), d.get("plant_codes")))'; }

SUBS=""
for U in plm.engineer plm.reviewer plm.approver; do
  RESP=$(issue_raw "$U")
  T=$(printf '%s' "$RESP" | jq_get access_token)
  if [ -n "${T:-}" ]; then
    CLAIMS=$(printf '%s' "$T" | decode 2>/dev/null)
    case "$CLAIMS" in
      *company_code=None*|*company_code=$'\n'*)
        ng "$U 클레임" "company_code 누락. @ax/auth parseClaims가 INVALID_CLAIMS로 401을 낸다" ;;
      *) ok "$U 토큰 발급 — $CLAIMS" ;;
    esac
    SUBS="$SUBS $(printf '%s' "$T" | python3 -c '
import sys,json,base64
t=sys.stdin.read().strip(); p=t.split(".")[1]; p+="="*(-len(p)%4)
print(json.loads(base64.urlsafe_b64decode(p)).get("sub",""))' 2>/dev/null)"
  else
    # 실패 시 원본 오류를 그대로 보여준다. v1에서는 이 정보가 없어 원인 추적이 늦었다.
    ERR=$(printf '%s' "$RESP" | head -c 400)
    ng "$U 토큰 발급" "$ERR"
    case "$ERR" in
      *"not fully set up"*)
        echo "        → 필수 액션이 남아 있다. §2가 실패했거나 Keycloak이 재시작됐다. 스크립트를 재실행한다." ;;
      *"invalid_client"*|*"unauthorized_client"*)
        echo "        → 클라이언트 $CLIENT_ID 의 Direct Access Grant가 꺼져 있다. §4 보정 결과를 확인한다." ;;
      *"invalid_grant"*)
        echo "        → 비밀번호 불일치 가능. PLM_ACTOR_PASSWORD=$USER_PW 로 §6이 재설정했는지 확인한다." ;;
    esac
  fi
done

# SoD 성립 조건. 세 sub가 서로 달라야 한다.
UNIQ=$(printf '%s\n' $SUBS | sort -u | grep -c . || true)
if [ "${UNIQ:-0}" = "3" ]; then
  ok "SoD 전제 충족 — 3 actor의 sub가 서로 다르다"
else
  ng "SoD 전제" "고유 sub ${UNIQ}개 (3 필요)"
fi

step "9. 결과"
printf '  OK %s · FAIL %s\n\n' "$PASS" "$FAIL"
if [ "$FAIL" = 0 ]; then
  cat <<EOF
  W3-4 실행 준비 완료. 다음을 실행한다.

    export KEYCLOAK_BASE=$KC
    export KEYCLOAK_REALM=$REALM
    export PLM_TOKEN_CLIENT=$CLIENT_ID
    export PLM_ACTOR_PASSWORD=$USER_PW

    # PLM은 반드시 oidc 모드로 기동한다 (P-B5 무우회 요건)
    AUTH_MODE=oidc OIDC_ISSUER=$KC/realms/$REALM \\
    OUTBOX_TRANSPORT=http \\
    OUTBOX_HTTP_REVISION_RELEASED_URL=http://localhost:4000/api/internal/events/plm-revision-released \\
    ./wave3-plm-run.sh

    # 별도 터미널
    ./wave3-e2e-plm-mes.sh

  주의. Keycloak 컨테이너를 재생성(--import-realm 재실행)하면 §1·§2 설정이 초기화된다.
        컨테이너를 다시 만들었다면 이 스크립트를 먼저 재실행한다.
EOF
else
  echo "  실패 항목을 해소한 뒤 재실행한다. 위 진단 메시지를 먼저 읽는다."
fi
exit "$FAIL"
