#!/usr/bin/env bash
# 로컬 ax-enterprise realm에 HRP 관리자·부서장·무역할 검증 사용자를 멱등 시드한다.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ENV_DEV="$SCRIPT_DIR/../../.env.dev"
[ -f "$ENV_DEV" ] || { echo "[ERROR] platform/.env.dev가 필요합니다" >&2; exit 1; }
set -a
source "$ENV_DEV"
set +a
python3 - <<'PY'
import json, os, urllib.error, urllib.parse, urllib.request
kc = os.environ.get("KEYCLOAK_BASE", "http://localhost:8081").rstrip("/")
realm = os.environ.get("KEYCLOAK_REALM", "ax-enterprise")
parsed = urllib.parse.urlparse(kc)
if parsed.scheme != "http" or parsed.hostname not in ("localhost", "127.0.0.1") or realm != "ax-enterprise":
    raise SystemExit("[ERROR] 로컬 ax-enterprise realm에서만 실행할 수 있습니다")
admin, admin_pw = os.environ.get("KEYCLOAK_ADMIN"), os.environ.get("KEYCLOAK_ADMIN_PASSWORD")
test_pw = os.environ.get("HRP_TEST_PASSWORD")
if not test_pw:
    raise SystemExit("[ERROR] .env.dev의 HRP_TEST_PASSWORD가 필요합니다")
if not admin or not admin_pw:
    raise SystemExit("[ERROR] Keycloak 관리자 자격증명이 필요합니다")
def request(method, url, body=None, bearer=None, form=False):
    headers = {"Authorization":"Bearer " + bearer} if bearer else {}
    data = None
    if body is not None:
        data = (urllib.parse.urlencode(body) if form else json.dumps(body)).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded" if form else "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            raw = response.read()
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        return exc.code, None
def require(status, allowed, label):
    if status not in allowed:
        raise SystemExit(f"[ERROR] {label}: HTTP {status}")
st, result = request("POST", kc + "/realms/master/protocol/openid-connect/token",
    {"client_id":"admin-cli","grant_type":"password","username":admin,"password":admin_pw}, form=True)
require(st, (200,), "관리자 인증")
if not result or not result.get("access_token"):
    raise SystemExit("[ERROR] 관리자 토큰 없음")
base = kc + "/admin/realms/" + realm
def api(method, path, body=None):
    return request(method, base + path, body, result["access_token"])
roles = {}
for name in ("hrp:admin", "hrp:supervisor"):
    encoded = urllib.parse.quote(name, safe="")
    st, obj = api("GET", "/roles/" + encoded)
    if st == 404:
        st, _ = api("POST", "/roles", {"name":name,"description":"AX-HRP role " + name})
        require(st, (201, 409), "역할 생성 " + name)
        st, obj = api("GET", "/roles/" + encoded)
    require(st, (200,), "역할 조회 " + name)
    roles[name] = {"id":obj["id"],"name":name}
for username, assigned in (("hrp.admin","hrp:admin"),("hrp.supervisor","hrp:supervisor"),("hrp.norole",None)):
    query = "/users?username=" + urllib.parse.quote(username) + "&exact=true"
    st, found = api("GET", query)
    require(st, (200,), "사용자 조회 " + username)
    if not found:
        st, _ = api("POST", "/users", {"username":username,"email":username + "@ax-ep.example",
            "enabled":True,"emailVerified":True,"requiredActions":[],"attributes":{"company_code":["AX"]}})
        require(st, (201, 409), "사용자 생성 " + username)
        st, found = api("GET", query)
        require(st, (200,), "사용자 재조회 " + username)
    if not found:
        raise SystemExit("[ERROR] 사용자 ID 없음 " + username)
    user = found[0]
    uid = user["id"]
    user.update({"enabled":True,"emailVerified":True,"requiredActions":[]})
    user.setdefault("attributes", {})["company_code"] = ["AX"]
    st, _ = api("PUT", "/users/" + uid, user)
    require(st, (200, 204), "사용자 속성 " + username)
    st, _ = api("PUT", "/users/" + uid + "/reset-password", {"type":"password","value":test_pw,"temporary":False})
    require(st, (200, 204), "비밀번호 설정 " + username)
    st, existing = api("GET", "/users/" + uid + "/role-mappings/realm")
    require(st, (200,), "역할 매핑 조회 " + username)
    remove = [{"id":item["id"],"name":item["name"]} for item in existing if item.get("name") in roles and item.get("name") != assigned]
    if remove:
        st, _ = api("DELETE", "/users/" + uid + "/role-mappings/realm", remove)
        require(st, (200, 204), "다른 HRP 역할 제거 " + username)
    if assigned and not any(item.get("name") == assigned for item in existing):
        st, _ = api("POST", "/users/" + uid + "/role-mappings/realm", [roles[assigned]])
        require(st, (201, 204), "역할 부여 " + username)
    print("[OK] " + username + " 역할 구성")
print("[OK] HRP 테스트 사용자 3명 준비(비밀번호 비출력)")
PY
