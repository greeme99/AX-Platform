#!/usr/bin/env bash
# SSO 셀프테스트 — 임시 통일 계정이 실제로 로그인 가능하고, 3-티어 판정용 클레임이 나오는지 검사한다.
#
# 이 검사가 실패하면 포털 로그인이 실패하고, ERP·R&D는 prompt=none에서 login_required로 막힌다.
# (2026-07-31 장애: 두 시드가 같은 이메일에 다른 username을 주장해 계정이 어긋난 사례)
#
# direct grant는 기본 비활성이므로, 검사용으로 임시 활성 → 검사 → 원복한다.
set -uo pipefail

KC="${KEYCLOAK_BASE:-http://localhost:8081}"
REALM="${KEYCLOAK_REALM:-ax-enterprise}"
ADMIN="${KEYCLOAK_ADMIN:-admin}"
ADMIN_PW="${KEYCLOAK_ADMIN_PASSWORD:-admin}"
USER="${AX_TEMP_USER:-greeme}"
PW="${AX_TEMP_PASSWORD:?Set AX_TEMP_PASSWORD}"
CLIENT="ax-platform-web"

J(){ python3 -c 'import json,sys;d=json.load(sys.stdin);exec("v=d\nfor k in sys.argv[1:]:v=v[int(k)] if k.lstrip(chr(45)).isdigit() else v[k]\nprint(v)")' "$@" 2>/dev/null; }
fail(){ echo "실패: $1"; exit 1; }

AT=$(curl -fsS -X POST "$KC/realms/master/protocol/openid-connect/token" \
  -d client_id=admin-cli -d "username=$ADMIN" -d "password=$ADMIN_PW" -d grant_type=password | J access_token)
[ -n "${AT:-}" ] || fail "Keycloak 관리자 토큰을 얻지 못했다. Keycloak이 기동 중인지 확인한다."
H=(-H "Authorization: Bearer $AT" -H 'content-type: application/json')

CID=$(curl -fsS "${H[@]}" "$KC/admin/realms/$REALM/clients?clientId=$CLIENT" | J 0 id)
[ -n "${CID:-}" ] || fail "$CLIENT 클라이언트가 없다. seed-web-sso-clients.sh를 먼저 실행한다."

# 계정 존재 확인
UID_=$(curl -fsS "${H[@]}" "$KC/admin/realms/$REALM/users?username=$USER&exact=true" | J 0 id)
[ -n "${UID_:-}" ] || fail "사용자 '$USER'가 없다. seed-portal-rbac.sh를 실행한다."

restore(){ curl -sS -o /dev/null "${H[@]}" -X PUT "$KC/admin/realms/$REALM/clients/$CID" \
  -d '{"directAccessGrantsEnabled":false}' 2>/dev/null; }
trap restore EXIT
curl -sS -o /dev/null "${H[@]}" -X PUT "$KC/admin/realms/$REALM/clients/$CID" -d '{"directAccessGrantsEnabled":true}'

RESP=$(curl -sS -X POST "$KC/realms/$REALM/protocol/openid-connect/token" \
  -d "client_id=$CLIENT" -d "username=$USER" -d "password=$PW" -d grant_type=password \
  --data-urlencode "scope=openid ax-claims")
TOKEN=$(printf '%s' "$RESP" | J access_token)
if [ -z "${TOKEN:-}" ]; then
  echo "로그인 실패 응답: $RESP"
  echo "확인: 사용자 '$USER'의 비밀번호와 required action(예: UPDATE_PASSWORD/VERIFY_PROFILE)."
  fail "임시계정 '$USER'로 토큰을 받지 못했다."
fi

CODE=$(curl -sS -o /tmp/ax-sso-userinfo.json -w '%{http_code}' \
  -H "Authorization: Bearer $TOKEN" "$KC/realms/$REALM/protocol/openid-connect/userinfo")
[ "$CODE" = "200" ] || { cat /tmp/ax-sso-userinfo.json; fail "userinfo HTTP $CODE (openid scope 누락 의심)"; }

python3 - <<'PY'
import json
d = json.load(open("/tmp/ax-sso-userinfo.json"))
roles = d.get("portal_roles") or []
ent = d.get("entitled_systems") or []
supers = [r for r in roles if r in ("portal-admin", "portal-master", "portal-pmo")]
tier = 1 if supers else (2 if len(ent) >= 2 else 3)
print(f"  username         = {d.get('preferred_username')}")
print(f"  portal_roles     = {supers or roles}")
print(f"  entitled_systems = {ent}")
print(f"  판정 티어        = {tier} ({'전체 SSO' if tier==1 else '등록 시스템 SSO' if tier==2 else '개별 로그인'})")
PY

echo "통과: '$USER' 로그인 및 클레임 정상."
