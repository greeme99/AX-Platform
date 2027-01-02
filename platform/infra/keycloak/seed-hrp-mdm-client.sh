#!/usr/bin/env bash
# 로컬 ax-enterprise realm에 HRP→MDM Pull 전용 서비스 계정을 멱등 생성한다.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ENV_DEV="$SCRIPT_DIR/../../.env.dev"
[ -f "$ENV_DEV" ] || { echo "[ERROR] platform/.env.dev가 필요합니다" >&2; exit 1; }
set -a
source "$ENV_DEV"
set +a
python3 - "$ENV_DEV" <<'PY'
import base64, json, os, pathlib, re, shlex, sys, tempfile, urllib.error, urllib.parse, urllib.request
env_path = pathlib.Path(sys.argv[1])
kc = os.environ.get("KEYCLOAK_BASE", "http://localhost:8081").rstrip("/")
realm = os.environ.get("KEYCLOAK_REALM", "ax-enterprise")
parsed = urllib.parse.urlparse(kc)
if parsed.scheme != "http" or parsed.hostname not in ("localhost", "127.0.0.1") or realm != "ax-enterprise":
    raise SystemExit("[ERROR] 로컬 ax-enterprise realm에서만 실행할 수 있습니다")
admin, password = os.environ.get("KEYCLOAK_ADMIN"), os.environ.get("KEYCLOAK_ADMIN_PASSWORD")
if not admin or not password:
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
    {"client_id":"admin-cli","grant_type":"password","username":admin,"password":password}, form=True)
require(st, (200,), "관리자 인증")
if not result or not result.get("access_token"):
    raise SystemExit("[ERROR] 관리자 토큰 없음")
base = kc + "/admin/realms/" + realm
def api(method, path, body=None):
    return request(method, base + path, body, result["access_token"])
st, profile = api("GET", "/users/profile")
require(st, (200,), "사용자 프로필")
if profile.get("unmanagedAttributePolicy") != "ENABLED":
    profile["unmanagedAttributePolicy"] = "ENABLED"
    st, _ = api("PUT", "/users/profile", profile)
    require(st, (200, 204), "속성 정책")
role = "svc:hrp-mdm"
st, role_obj = api("GET", "/roles/" + urllib.parse.quote(role, safe=""))
if st == 404:
    st, _ = api("POST", "/roles", {"name":role,"description":"HRP MDM snapshot read service"})
    require(st, (201, 409), "역할 생성")
    st, role_obj = api("GET", "/roles/" + urllib.parse.quote(role, safe=""))
require(st, (200,), "역할 조회")
client_name = "svc-hrp-mdm"
st, clients = api("GET", "/clients?clientId=" + client_name)
require(st, (200,), "클라이언트 조회")
if not clients:
    st, _ = api("POST", "/clients", {"clientId":client_name,"protocol":"openid-connect","enabled":True,
        "publicClient":False,"serviceAccountsEnabled":True,"standardFlowEnabled":False,
        "directAccessGrantsEnabled":False,"implicitFlowEnabled":False})
    require(st, (201, 409), "클라이언트 생성")
    st, clients = api("GET", "/clients?clientId=" + client_name)
require(st, (200,), "클라이언트 재조회")
cid = clients[0]["id"]
st, client = api("GET", "/clients/" + cid)
require(st, (200,), "클라이언트 설정")
client.update({"enabled":True,"publicClient":False,"serviceAccountsEnabled":True,
               "standardFlowEnabled":False,"directAccessGrantsEnabled":False,"implicitFlowEnabled":False})
st, _ = api("PUT", "/clients/" + cid, client)
require(st, (200, 204), "client_credentials 설정")
mappers = [
    ("ax-sub","oidc-usermodel-property-mapper",{"user.attribute":"id","claim.name":"sub","jsonType.label":"String","access.token.claim":"true","id.token.claim":"true","userinfo.token.claim":"true"}),
    ("ax-roles","oidc-usermodel-realm-role-mapper",{"multivalued":"true","claim.name":"roles","jsonType.label":"String","access.token.claim":"true","id.token.claim":"true","userinfo.token.claim":"true"}),
    ("ax-company-code","oidc-usermodel-attribute-mapper",{"user.attribute":"company_code","claim.name":"company_code","jsonType.label":"String","access.token.claim":"true","id.token.claim":"true","userinfo.token.claim":"true"}),
]
st, existing = api("GET", "/clients/" + cid + "/protocol-mappers/models")
require(st, (200,), "매퍼 조회")
by_name = {m["name"]:m for m in existing}
for name, kind, config in mappers:
    payload = {"name":name,"protocol":"openid-connect","protocolMapper":kind,"config":config}
    if name in by_name:
        st, _ = api("PUT", "/clients/" + cid + "/protocol-mappers/models/" + by_name[name]["id"], payload)
        require(st, (200, 204), "매퍼 보정 " + name)
    else:
        st, _ = api("POST", "/clients/" + cid + "/protocol-mappers/models", payload)
        require(st, (201, 409), "매퍼 생성 " + name)
st, service_user = api("GET", "/clients/" + cid + "/service-account-user")
require(st, (200,), "서비스 사용자")
uid = service_user["id"]
st, user = api("GET", "/users/" + uid)
require(st, (200,), "서비스 사용자 속성")
user.setdefault("attributes", {})["company_code"] = ["AX"]
user["requiredActions"] = []
st, _ = api("PUT", "/users/" + uid, user)
require(st, (200, 204), "회사 속성")
st, mapped = api("GET", "/users/" + uid + "/role-mappings/realm")
require(st, (200,), "역할 매핑 조회")
if not any(item.get("name") == role for item in mapped):
    st, _ = api("POST", "/users/" + uid + "/role-mappings/realm", [{"id":role_obj["id"],"name":role}])
    require(st, (201, 204), "역할 매핑")
st, secret_rep = api("GET", "/clients/" + cid + "/client-secret")
require(st, (200,), "client secret 조회")
secret = (secret_rep or {}).get("value")
if not secret:
    st, secret_rep = api("POST", "/clients/" + cid + "/client-secret")
    require(st, (200, 201), "client secret 생성")
    secret = (secret_rep or {}).get("value")
if not secret:
    raise SystemExit("[ERROR] client secret 없음")
token_url = kc + "/realms/" + realm + "/protocol/openid-connect/token"
st, token_rep = request("POST", token_url, {"grant_type":"client_credentials","client_id":client_name,"client_secret":secret}, form=True)
require(st, (200,), "서비스 토큰 발급")
token = token_rep["access_token"]
segment = token.split(".")[1]
claims = json.loads(base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4)))
if not claims.get("sub") or claims.get("company_code") != "AX" or role not in claims.get("roles", []):
    raise SystemExit("[ERROR] 서비스 토큰 필수 클레임 누락")
snapshot_url = "http://127.0.0.1:4010/api/v1/mdm/snapshot"
st, _ = request("GET", snapshot_url + "?companyCode=AX", bearer=token)
require(st, (200,), "MDM snapshot 인증")
updates = {"MDM_SNAPSHOT_URL":snapshot_url,"HRP_MDM_TOKEN_URL":token_url,
           "HRP_MDM_CLIENT_ID":client_name,"HRP_MDM_CLIENT_SECRET":secret}
lines = env_path.read_text().splitlines()
for key, value in updates.items():
    entry = key + "=" + shlex.quote(value)
    matches = [i for i, line in enumerate(lines) if re.match(r"^(?:export\s+)?" + re.escape(key) + r"=", line)]
    if matches:
        lines[matches[0]] = entry
        for i in reversed(matches[1:]):
            lines.pop(i)
    else:
        lines.append(entry)
fd, temp_name = tempfile.mkstemp(prefix=".env.dev.hrp.", dir=env_path.parent)
try:
    os.fchmod(fd, 0o600)
    with os.fdopen(fd, "w") as output:
        output.write("\n".join(lines) + "\n")
    os.replace(temp_name, env_path)
finally:
    if os.path.exists(temp_name):
        os.unlink(temp_name)
print("[OK] svc-hrp-mdm client·필수 클레임·MDM snapshot 200")
print("[OK] MDM 설정 4개를 platform/.env.dev에 기록(값 비출력)")
PY
