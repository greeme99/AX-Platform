#!/usr/bin/env python3
"""Self-contained Wave 1 O2C + Phase 2 MM + Inventory/LOT + RBAC + Outbox Worker E2E runner."""

import base64
import json
from concurrent.futures import ThreadPoolExecutor
import os
import ssl
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

KID = "ax-erp-e2e-kid-1"
AUDIENCE = "ax-erp-api"
INTERNAL_SECRET = "e2e-internal-secret"
API_PORT = int(os.environ.get("E2E_API_PORT", "14020"))
DATABASE_URL = os.environ.get(
    "DATABASE_URL", "postgresql://erp_e2e:erp_e2e_password@127.0.0.1:15439/axedp_e2e"
)
PG_CONTAINER = os.environ.get("PG_CONTAINER", "ax-erp-wave1-e2e-pg")


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def int_to_b64url(n: int) -> str:
    length = (n.bit_length() + 7) // 8
    return b64url(n.to_bytes(length, "big"))


def sign_rs256_jwt(private_key, claims: dict, kid: str = KID) -> str:
    header = {"alg": "RS256", "typ": "JWT", "kid": kid}
    h_b64 = b64url(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    p_b64 = b64url(json.dumps(claims, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{h_b64}.{p_b64}".encode("ascii")
    sig = private_key.sign(signing_input, padding.PKCS1v15(), hashes.SHA256())
    return f"{h_b64}.{p_b64}.{b64url(sig)}"


def start_mock_servers(jwks_doc: dict):
    jwks_body = json.dumps(jwks_doc).encode("utf-8")
    relayed_events = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path.endswith("/protocol/openid-connect/certs"):
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(jwks_body)))
                self.end_headers()
                self.wfile.write(jwks_body)
            else:
                self.send_response(404)
                self.end_headers()

        def do_POST(self):
            if self.path == "/wms-relay":
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length).decode("utf-8")
                relayed_events.append(
                    {
                        "secret": self.headers.get("X-Internal-Event-Secret"),
                        "body": json.loads(raw) if raw else None,
                    }
                )
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"ok":true}')
            else:
                self.send_response(404)
                self.end_headers()

        def log_message(self, format, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port, relayed_events



def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def start_mtls_mes_server(temp_dir: str, real_mes_api_dir: str | None = None, real_mes_database_url: str | None = None):
    """Create an ephemeral synthetic CA and SPIFFE client identity; never persist credentials."""
    ca_key = os.path.join(temp_dir, "ca.key")
    ca_cert = os.path.join(temp_dir, "ca.pem")
    server_key = os.path.join(temp_dir, "server.key")
    server_csr = os.path.join(temp_dir, "server.csr")
    server_cert = os.path.join(temp_dir, "server.pem")
    client_key = os.path.join(temp_dir, "client.key")
    client_csr = os.path.join(temp_dir, "client.csr")
    client_cert = os.path.join(temp_dir, "client.pem")
    identity_file = os.path.join(temp_dir, "client-identity.pem")
    server_ext = os.path.join(temp_dir, "server.ext")
    client_ext = os.path.join(temp_dir, "client.ext")

    def openssl(*args):
        result = subprocess.run(["openssl", *args], capture_output=True, text=True)
        if result.returncode:
            raise RuntimeError(f"synthetic certificate generation failed: {result.stderr}")

    openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", ca_key,
            "-out", ca_cert, "-days", "1", "-subj", "/CN=AX-P64-Synthetic-CA")
    openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", server_key,
            "-out", server_csr, "-subj", "/CN=localhost")
    Path(server_ext).write_text("subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n")
    openssl("x509", "-req", "-in", server_csr, "-CA", ca_cert, "-CAkey", ca_key,
            "-CAcreateserial", "-out", server_cert, "-days", "1", "-extfile", server_ext)
    openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", client_key,
            "-out", client_csr, "-subj", "/CN=ax-erp-shipment-instruction")
    Path(client_ext).write_text("subjectAltName=URI:spiffe://ax-erp/shipment-instruction\nextendedKeyUsage=clientAuth\n")
    openssl("x509", "-req", "-in", client_csr, "-CA", ca_cert, "-CAkey", ca_key,
            "-CAcreateserial", "-out", client_cert, "-days", "1", "-extfile", client_ext)
    Path(identity_file).write_bytes(Path(client_cert).read_bytes() + Path(client_key).read_bytes())

    if real_mes_api_dir:
        if not real_mes_database_url:
            raise RuntimeError("P66 actual MES mode requires a synthetic MES PostgreSQL URL")
        database_name = real_mes_database_url.split("?", 1)[0].rsplit("/", 1)[-1]
        subprocess.run(["docker", "exec", PG_CONTAINER, "createdb", "-U", "erp_e2e", database_name],
                       check=True, capture_output=True, text=True)
        mes_env = os.environ.copy()
        mes_env.update({
            "DATABASE_URL": real_mes_database_url,
            "PORT": str(_free_port()),
            "ERP_SHIPMENT_INSTRUCTION_MTLS_KEY_FILE": server_key,
            "ERP_SHIPMENT_INSTRUCTION_MTLS_CERT_FILE": server_cert,
            "ERP_SHIPMENT_INSTRUCTION_MTLS_CA_FILE": ca_cert,
            "ERP_SHIPMENT_INSTRUCTION_MTLS_EXPECTED_SPIFFE_URI": "spiffe://ax-erp/shipment-instruction",
            "ERP_SHIPMENT_INSTRUCTION_MTLS_BIND_HOST": "127.0.0.1",
        })
        subprocess.run(["npx", "prisma", "db", "push", "--schema", "prisma/schema.prisma", "--skip-generate"],
                       cwd=real_mes_api_dir, env=mes_env, check=True, capture_output=True, text=True, timeout=120)
        port = _free_port()
        mes_env["ERP_SHIPMENT_INSTRUCTION_MTLS_PORT"] = str(port)
        mes_proc = subprocess.Popen(["node", "dist/src/main.js"], cwd=real_mes_api_dir, env=mes_env,
                                    stdout=open(os.path.join(temp_dir, "p66-mes.log"), "wb"),
                                    stderr=subprocess.STDOUT)
        context = ssl.create_default_context(cafile=ca_cert)
        context.load_cert_chain(identity_file)
        probe_url = f"https://localhost:{port}/internal/erp/shipment-lot-reservation-created"
        probe = urllib.request.Request(probe_url, data=b"{", headers={"Content-Type": "application/json"}, method="POST")
        deadline = time.time() + 45
        while time.time() < deadline:
            if mes_proc.poll() is not None:
                mes_log = Path(os.path.join(temp_dir, "p66-mes.log")).read_text(errors="replace")
                raise RuntimeError("P66 actual MES Nest process exited before the mTLS listener became ready: "
                                   + mes_log[-4000:])
            try:
                with urllib.request.urlopen(probe, context=context, timeout=1):
                    pass
            except urllib.error.HTTPError as error:
                if error.code == 400:
                    return mes_proc, port, ca_cert, identity_file, []
                raise
            except Exception:
                time.sleep(0.25)
        mes_proc.terminate()
        raise RuntimeError("P66 actual MES Nest mTLS listener did not become ready")

    received = []

    class MesHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            if self.path not in (
                "/internal/erp/shipment-instruction-issued",
                "/internal/erp/shipment-lot-reservation-created",
            ):
                self.send_response(404)
                self.end_headers()
                return
            peer = self.connection.getpeercert()
            uris = [value for kind, value in peer.get("subjectAltName", ()) if kind == "URI"]
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            received.append({"path": self.path, "uris": uris, "body": body})
            # Force a retry once to prove the producer retries the same CloudEvent identity and content.
            if len(received) == 1:
                self.send_response(503)
                self.end_headers()
                return
            if self.path == "/internal/erp/shipment-instruction-issued":
                response = json.dumps({"outcome": "created", "linkStatus": "LINKED", "shipmentLinks": [
                    {"lineId": line["lineId"], "shipmentId": "SHP-ERP-" + line["lineId"]}
                    for line in body["data"]["lines"]
                ]}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(response)))
                self.end_headers()
                self.wfile.write(response)
                return
            self.send_response(202)
            self.end_headers()

        def log_message(self, format, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), MesHandler)
    context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    context.load_cert_chain(server_cert, server_key)
    context.load_verify_locations(cafile=ca_cert)
    context.verify_mode = ssl.CERT_REQUIRED
    server.socket = context.wrap_socket(server.socket, server_side=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, server.server_address[1], ca_cert, identity_file, received

def start_mtls_response_loss_proxy(temp_dir: str, ca_file: str, server_cert: str, server_key: str,
                                     client_identity: str, target_url: str):
    received = []
    class ProxyHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            context = ssl.create_default_context(cafile=ca_file)
            context.load_cert_chain(client_identity)
            forward = urllib.request.Request(target_url, data=raw,
                                             headers={"Content-Type": "application/json"}, method="POST")
            try:
                with urllib.request.urlopen(forward, context=context, timeout=10) as response:
                    backend_status = response.status
                    backend_body = response.read()
            except urllib.error.HTTPError as error:
                backend_status = error.code
                backend_body = error.read()
            body = json.loads(raw.decode("utf-8"))
            received.append({"body": body, "backend_status": backend_status})
            if len(received) == 1:
                # The actual MES has durably committed the event; intentionally lose only this response.
                self.close_connection = True
                try:
                    self.connection.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
                self.connection.close()
                return
            self.send_response(backend_status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(backend_body)))
            self.end_headers()
            self.wfile.write(backend_body)
        def log_message(self, format, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), ProxyHandler)
    context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    context.load_cert_chain(server_cert, server_key)
    context.load_verify_locations(cafile=ca_file)
    context.verify_mode = ssl.CERT_REQUIRED
    server.socket = context.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, server.server_address[1], received


def http_json(method: str, url: str, payload=None, headers=None):
    hdrs = {"Accept": "application/json"}
    if headers:
        hdrs.update(headers)
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8")
        try:
            body = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            body = raw
        return e.code, body


def wait_for_health(base_url: str, timeout_s: float = 20.0):
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            code, body = http_json("GET", f"{base_url}/health")
            if code == 200 and isinstance(body, dict) and body.get("status") == "ok":
                return
        except Exception:
            pass
        time.sleep(0.25)
    raise RuntimeError("ax-erp-api /health did not become ready in time")


def psql_scalar(sql: str) -> str:
    cmd = [
        "docker", "exec", PG_CONTAINER,
        "psql", "-U", "erp_e2e", "-d", "axedp_e2e",
        "-t", "-A", "-c", sql,
    ]
    return subprocess.check_output(cmd, text=True).strip()


def psql_exec(sql: str):
    cmd = [
        "docker", "exec", PG_CONTAINER,
        "psql", "-v", "ON_ERROR_STOP=1", "-U", "erp_e2e", "-d", "axedp_e2e",
        "-c", sql,
    ]
    subprocess.run(cmd, check=True, capture_output=True, text=True)


def p66_mes_psql_scalar(sql: str) -> str:
    database_name = os.environ.get("P66_MES_DATABASE_URL", "").split("?", 1)[0].rsplit("/", 1)[-1]
    cmd = ["docker", "exec", PG_CONTAINER, "psql", "-U", "erp_e2e", "-d", database_name, "-t", "-A", "-c", sql]
    return subprocess.check_output(cmd, text=True).strip()


def http_json_mtls(url: str, payload, identity_file: str, ca_file: str):
    context = ssl.create_default_context(cafile=ca_file)
    context.load_cert_chain(identity_file)
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers={"Accept": "application/json", "Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, context=context, timeout=10) as response:
            raw = response.read().decode("utf-8")
            return response.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as error:
        raw = error.read().decode("utf-8")
        try:
            body = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            body = raw
        return error.code, body


def check(label: str, cond: bool, detail: str = ""):
    if not cond:
        raise AssertionError(f"FAIL: {label} ({detail})")
    print(f"PASS: {label}")


def main() -> int:
    services_dir = Path(__file__).resolve().parents[2]
    api_bin = os.environ.get("AX_ERP_API_BIN") or str(services_dir / "target" / "debug" / "ax-erp-api")
    worker_bin = os.environ.get("AX_ERP_WORKER_BIN") or str(services_dir / "target" / "debug" / "ax-erp-worker")
    for p in (api_bin, worker_bin):
        if not Path(p).exists():
            print(f"ERROR: binary not found at {p}. Build it first.", file=sys.stderr)
            return 1

    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pub = private_key.public_key().public_numbers()
    jwks_doc = {
        "keys": [
            {
                "kty": "RSA", "use": "sig", "alg": "RS256", "kid": KID,
                "n": int_to_b64url(pub.n), "e": int_to_b64url(pub.e),
            }
        ]
    }
    mock_server, mock_port, relayed_events = start_mock_servers(jwks_doc)
    tls_tmp = tempfile.TemporaryDirectory(prefix="ax-p64-mtls-")
    p66_mes_api_dir = os.environ.get("P66_MES_API_DIR")
    p66_mes_database_url = os.environ.get("P66_MES_DATABASE_URL")
    mes_server, mes_port, mes_ca_file, mes_identity_file, mes_events = start_mtls_mes_server(
        tls_tmp.name, p66_mes_api_dir, p66_mes_database_url)
    issuer = f"http://127.0.0.1:{mock_port}/realms/ax-enterprise"
    wms_relay_url = f"http://127.0.0.1:{mock_port}/wms-relay"
    mes_relay_url = f"https://localhost:{mes_port}/internal/erp/shipment-instruction-issued"
    actual_mes_reservation_url = f"https://localhost:{mes_port}/internal/erp/shipment-lot-reservation-created"
    mes_reservation_url = actual_mes_reservation_url
    p66_proxy_server, p66_proxy_events = None, []
    if p66_mes_api_dir:
        p66_proxy_server, p66_proxy_port, p66_proxy_events = start_mtls_response_loss_proxy(
            tls_tmp.name, mes_ca_file, os.path.join(tls_tmp.name, "server.pem"),
            os.path.join(tls_tmp.name, "server.key"), mes_identity_file, actual_mes_reservation_url)
        mes_reservation_url = f"https://localhost:{p66_proxy_port}/internal/erp/shipment-lot-reservation-created"

    now = datetime.now(timezone.utc)
    admin_jwt = sign_rs256_jwt(private_key, {
        "sub": "e2e-admin-1", "iss": issuer, "aud": AUDIENCE,
        "exp": int((now + timedelta(hours=1)).timestamp()),
        "company_code": "AX01", "roles": ["erp:admin"], "preferred_username": "e2e-admin",
    })
    viewer_jwt = sign_rs256_jwt(private_key, {
        "sub": "e2e-viewer-1", "iss": issuer, "aud": AUDIENCE,
        "exp": int((now + timedelta(hours=1)).timestamp()),
        "company_code": "AX01", "roles": ["erp:viewer"],
    })
    bad_iss_jwt = sign_rs256_jwt(private_key, {
        "sub": "e2e-user-1", "iss": "http://wrong-issuer.local/realms/other", "aud": AUDIENCE,
        "exp": int((now + timedelta(hours=1)).timestamp()),
        "company_code": "AX01", "roles": ["erp:admin"],
    })

    env = os.environ.copy()
    env.update({
        "DATABASE_URL": DATABASE_URL,
        "PORT": str(API_PORT),
        "AUTH_REQUIRED": "true",
        "KEYCLOAK_ISSUER": issuer,
        "KEYCLOAK_AUDIENCE": AUDIENCE,
        "INTERNAL_EVENT_SECRET": INTERNAL_SECRET,
        "WMS_SHIPMENT_INSTRUCTION_URL": wms_relay_url,
        "MES_SHIPMENT_INSTRUCTION_URL": mes_relay_url,
        "MES_SHIPMENT_RESERVATION_URL": mes_reservation_url,
        "MES_SHIPMENT_INSTRUCTION_MTLS_IDENTITY_FILE": mes_identity_file,
        "MES_SHIPMENT_INSTRUCTION_MTLS_CA_FILE": mes_ca_file,
        "ERP_SHIPMENT_LOT_RESERVATION_LEASE_SECONDS": "300",
        "OUTBOX_POLL_MS": "200",
        "RUST_LOG": "ax_erp_api=warn,ax_erp_worker=warn",
    })

    api_proc = subprocess.Popen([api_bin], env=env)
    worker_proc = subprocess.Popen([worker_bin], env=env)
    unconfigured_api_proc = None
    base_url = f"http://127.0.0.1:{API_PORT}"
    auth_headers = {"Authorization": f"Bearer {admin_jwt}"}
    viewer_headers = {"Authorization": f"Bearer {viewer_jwt}"}
    secret_headers = {"X-Internal-Event-Secret": INTERNAL_SECRET}

    try:
        wait_for_health(base_url)

        # An absent secret must fail closed on the internal WMS issue endpoint.
        no_secret_env = env.copy()
        no_secret_env.pop("INTERNAL_EVENT_SECRET", None)
        no_secret_env["PORT"] = str(API_PORT + 1)
        unconfigured_api_proc = subprocess.Popen([api_bin], env=no_secret_env)
        no_secret_url = f"http://127.0.0.1:{API_PORT + 1}"
        wait_for_health(no_secret_url)
        no_secret_event = {
            "id": str(uuid.uuid4()), "type": "wms.goods-issue.completed", "source": "urn:ax:wms",
            "time": now.isoformat(),
            "data": {"refType": "SHIPMENT_INSTRUCTION", "refId": str(uuid.uuid4()), "quantity": "1"},
        }
        code, _ = http_json("POST", f"{no_secret_url}/internal/events/wms-goods-issue", no_secret_event)
        check("WMS goods issue rejects requests when internal secret is unconfigured (401)", code == 401, f"got {code}")
        unconfigured_api_proc.terminate()
        unconfigured_api_proc.wait(timeout=5)
        unconfigured_api_proc = None

        # Auth & Security checks
        code, body = http_json("GET", f"{base_url}/health")
        check("GET /health public", code == 200 and body == {"status": "ok"}, f"{code} {body}")
        code, _ = http_json("GET", f"{base_url}/customers")
        check("GET /customers rejects missing Bearer token (401)", code == 401, f"got {code}")
        code, _ = http_json("GET", f"{base_url}/customers", headers={"Authorization": f"Bearer {bad_iss_jwt}"})
        check("GET /customers rejects wrong-issuer RS256 JWT (401)", code == 401, f"got {code}")

        # MDM / WMS sync
        item_id = str(uuid.uuid4())
        item_env = {
            "id": str(uuid.uuid4()), "type": "mdm.item.upserted", "source": "urn:ax:mdm",
            "time": now.isoformat(),
            "data": {"id": item_id, "itemCode": f"ITEM-{item_id[:8]}", "itemName": "E2E Product", "itemType": "PRODUCT", "baseUom": "EA", "companyCode": "AX01"},
        }
        code, _ = http_json("POST", f"{base_url}/internal/events/mdm-item-upserted", item_env, {"X-Internal-Event-Secret": "wrong"})
        check("Internal MDM sync rejects bad secret (401)", code == 401, f"got {code}")
        code, body = http_json("POST", f"{base_url}/internal/events/mdm-item-upserted", item_env, secret_headers)
        check("MDM item upsert applied", code == 200 and body == {"applied": True}, f"{code} {body}")
        code, body = http_json("POST", f"{base_url}/internal/events/mdm-item-upserted", item_env, secret_headers)
        check("MDM item upsert replay ignored", code == 200 and body == {"applied": False}, f"{code} {body}")
        if p66_mes_api_dir:
            p66_mes_psql_scalar(
                f"INSERT INTO \"Item\" (\"id\", \"itemCode\", \"mdmItemId\", \"name\", \"itemType\", \"unit\", \"updatedAt\") "
                f"VALUES ('p66-{item_id[:8]}', '{item_env['data']['itemCode']}', '{item_id}', 'P66 synthetic item', 'PRODUCT', 'EA', NOW()) "
                f"ON CONFLICT (\"mdmItemId\") DO NOTHING RETURNING \"id\";"
            )

        wh_id = str(uuid.uuid4())
        wh_code = f"WH-{wh_id[:6].upper()}"
        wh_env = {
            "id": str(uuid.uuid4()), "type": "wms.warehouse.synced", "source": "urn:ax:wms",
            "time": now.isoformat(),
            "data": {"id": wh_id, "companyCode": "AX01", "warehouseCode": wh_code, "warehouseName": "E2E Main WH"},
        }
        code, body = http_json("POST", f"{base_url}/internal/events/wms-warehouse-synced", wh_env, secret_headers)
        check("WMS warehouse sync applied", code == 200 and body == {"applied": True}, f"{code} {body}")

        # Phase 2 Procurement/MM + Inbound LOT creation (4 + 6 = 10 EA in 2 LOTs)
        code, vendor = http_json("POST", f"{base_url}/vendors", {"vendorName": "E2E Supplier", "companyCode": "AX01"}, auth_headers)
        check("POST /vendors (RS256 JWT)", code == 201 and "id" in vendor, f"{code} {vendor}")
        code, po = http_json("POST", f"{base_url}/purchase-orders", {
            "vendorId": vendor["id"], "poType": "STANDARD", "companyCode": "AX01",
            "lines": [{"lineNo": 1, "itemId": item_id, "orderedQty": "10", "uom": "EA", "unitPrice": "500"}],
        }, auth_headers)
        check("POST /purchase-orders DRAFT", code == 201 and po["status"] == "DRAFT", f"{code} {po}")
        po_id, po_line_id = po["id"], po["lines"][0]["id"]

        # RBAC check: viewer cannot approve PO
        code, _ = http_json("POST", f"{base_url}/purchase-orders/{po_id}/approve", {}, viewer_headers)
        check("RBAC: viewer rejected on PO approve (403)", code == 403, f"got {code}")

        code, approved = http_json("POST", f"{base_url}/purchase-orders/{po_id}/approve", {}, auth_headers)
        check("POST /purchase-orders/:id/approve", code == 200 and approved["status"] == "APPROVED", f"{code} {approved}")

        code, _ = http_json("POST", f"{base_url}/purchase-orders/{po_id}/goods-receipts", {
            "warehouseCode": wh_code, "lines": [{"purchaseOrderLineId": po_line_id, "quantity": "4"}],
        }, auth_headers)
        check("Partial goods receipt (4/10) creates LOT #1", code == 201, f"got {code}")
        code, po_mid = http_json("GET", f"{base_url}/purchase-orders/{po_id}", headers=auth_headers)
        check("PO status is PARTIALLY_RECEIVED", code == 200 and po_mid["status"] == "PARTIALLY_RECEIVED", f"{code} {po_mid}")

        code, _ = http_json("POST", f"{base_url}/purchase-orders/{po_id}/goods-receipts", {
            "warehouseCode": wh_code, "lines": [{"purchaseOrderLineId": po_line_id, "quantity": "6"}],
        }, auth_headers)
        check("Remaining goods receipt (10/10) creates LOT #2", code == 201, f"got {code}")
        code, po_done = http_json("GET", f"{base_url}/purchase-orders/{po_id}", headers=auth_headers)
        check("PO status is RECEIVED", code == 200 and po_done["status"] == "RECEIVED", f"{code} {po_done}")

        code, inv_rows = http_json("GET", f"{base_url}/inventory?warehouseCode={wh_code}&itemId={item_id}", headers=auth_headers)
        check("Inventory on-hand == 10 after GR", code == 200 and len(inv_rows) == 1 and Decimal(str(inv_rows[0]["qtyOnHand"])) == Decimal("10"), f"{code} {inv_rows}")

        # Wave 1 O2C + Outbound FIFO LOT consumption (10 EA consumes LOT #1 (4) + LOT #2 (6))
        code, cust = http_json("POST", f"{base_url}/customers", {"customerName": "Wave1 E2E Customer", "companyCode": "AX01"}, auth_headers)
        check("POST /customers (RS256 JWT)", code == 201 and "id" in cust, f"{code} {cust}")
        partner_id = str(uuid.uuid4())
        mdm_customer_event = {"id": str(uuid.uuid4()), "type": "mdm.partner.upserted", "source": "/domains/mdm",
                              "time": datetime.now(timezone.utc).isoformat(),
                              "data": {"id": partner_id, "partnerCode": cust["customerCode"],
                                       "partnerName": "Wave1 E2E Customer", "companyCode": "AX01",
                                       "status": "ACTIVE", "version": 1,
                                       "roles": [{"role": "CUSTOMER", "isActive": True}]}}
        code, synced = http_json("POST", f"{base_url}/internal/events/mdm-partner-upserted", mdm_customer_event,
                                 secret_headers)
        check("versioned MDM CUSTOMER role projected to exact ERP customer", code == 200 and synced["applied"]
              and psql_scalar(f"SELECT (mdm_partner_id='{partner_id}' AND mdm_version=1 AND customer_role_active)::text FROM erp.customers WHERE id='{cust['id']}'") == "true", f"{code} {synced}")
        code, so = http_json("POST", f"{base_url}/sales-orders", {
            "customerId": cust["id"], "companyCode": "AX01", "currency": "KRW",
            "lines": [{"lineNo": 1, "itemId": item_id, "quantity": "10", "uom": "EA", "unitPrice": "1000"}],
        }, auth_headers)
        check("POST /sales-orders DRAFT", code == 201 and so["status"] == "DRAFT", f"{code} {so}")
        so_id = so["id"]

        code, confirmed = http_json("POST", f"{base_url}/sales-orders/{so_id}/confirm", {"warehouseCode": wh_code}, auth_headers)
        check("POST /sales-orders/:id/confirm", code == 200 and confirmed["status"] == "CONFIRMED", f"{code} {confirmed}")

        si_line_id = psql_scalar(
            f"SELECT sil.id FROM erp.shipment_instruction_lines sil "
            f"JOIN erp.shipment_instructions si ON si.id = sil.shipment_instruction_id "
            f"WHERE si.sales_order_id = '{so_id}' LIMIT 1;"
        )
        check("ShipmentInstructionLine persisted", len(si_line_id) == 36, f"got '{si_line_id}'")

        reservation_path = f"{base_url}/shipment-instruction-lines/{si_line_id}/lot-reservations"
        code, _ = http_json("POST", reservation_path, {"requestId": str(uuid.uuid4()), "quantity": "1", "uom": "EA"}, auth_headers)
        check("FIFO reservation waits for durable MES-owned Shipment ID", code == 409, str(code))
        deadline = time.time() + 30
        mes_shipment_id = ""
        while time.time() < deadline:
            mes_shipment_id = psql_scalar(f"SELECT mes_shipment_id FROM erp.mes_shipment_line_links WHERE shipment_instruction_line_id='{si_line_id}'")
            if mes_shipment_id:
                break
            time.sleep(0.2)
        check("mTLS MES Shipment ID persisted before reservation", bool(mes_shipment_id), mes_shipment_id)
        revoked = json.loads(json.dumps(mdm_customer_event))
        revoked["id"] = str(uuid.uuid4())
        revoked["data"]["version"] = 2
        revoked["data"]["roles"][0]["isActive"] = False
        code, _ = http_json("POST", f"{base_url}/internal/events/mdm-partner-upserted", revoked, secret_headers)
        code_reserve, _ = http_json("POST", reservation_path, {"requestId": str(uuid.uuid4()), "quantity": "1", "uom": "EA"}, auth_headers)
        check("revoked MDM CUSTOMER role blocks FIFO reservation", code == 200 and code_reserve == 409, str(code_reserve))
        stale = json.loads(json.dumps(mdm_customer_event))
        stale["id"] = str(uuid.uuid4())
        http_json("POST", f"{base_url}/internal/events/mdm-partner-upserted", stale, secret_headers)
        check("stale MDM version cannot restore CUSTOMER role", psql_scalar(f"SELECT customer_role_active::text FROM erp.customers WHERE id='{cust['id']}'") == "false")
        restored = json.loads(json.dumps(mdm_customer_event))
        restored["id"] = str(uuid.uuid4())
        restored["data"]["version"] = 3
        code, _ = http_json("POST", f"{base_url}/internal/events/mdm-partner-upserted", restored, secret_headers)
        check("new active MDM CUSTOMER version restores reservation eligibility", code == 200)
        # ERP source masters, not a caller-supplied header, must agree on base UOM and active company/warehouse.
        psql_exec(f"UPDATE erp.item_references SET base_uom='KG' WHERE item_id='{item_id}'")
        code, _ = http_json("POST", reservation_path, {
            "requestId": str(uuid.uuid4()), "quantity": "1", "uom": "EA",
        }, auth_headers)
        check("Reservation rejects shipment UOM that differs from ERP item base UOM", code == 409, f"got {code}")
        psql_exec(f"UPDATE erp.item_references SET base_uom='EA' WHERE item_id='{item_id}'")

        psql_exec(f"UPDATE erp.item_references SET status='INACTIVE' WHERE item_id='{item_id}'")
        code, _ = http_json("POST", reservation_path, {
            "requestId": str(uuid.uuid4()), "quantity": "1", "uom": "EA",
        }, auth_headers)
        check("Reservation rejects inactive ERP item master", code == 409, f"got {code}")
        psql_exec(f"UPDATE erp.item_references SET status='ACTIVE' WHERE item_id='{item_id}'")

        psql_exec(f"UPDATE erp.warehouse_references SET status='INACTIVE' WHERE warehouse_code='{wh_code}'")
        code, _ = http_json("POST", reservation_path, {
            "requestId": str(uuid.uuid4()), "quantity": "1", "uom": "EA",
        }, auth_headers)
        check("Reservation rejects inactive ERP warehouse master", code == 409, f"got {code}")
        psql_exec(f"UPDATE erp.warehouse_references SET status='ACTIVE' WHERE warehouse_code='{wh_code}'")

        # Reservation and its evidence outbox event share one DB transaction. Force outbox
        # insertion to fail and verify neither row survives the rollback.
        failed_request_id = str(uuid.uuid4())
        psql_exec("""
            CREATE FUNCTION e2e_fail_p64_reservation_outbox() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN
              IF NEW.type = ''com.ax.erp.shipment-lot-reservation.created.v1'' THEN
                RAISE EXCEPTION ''synthetic P64 outbox insert failure'';
              END IF;
              RETURN NEW;
            END;';
            CREATE TRIGGER e2e_fail_p64_reservation_outbox
              BEFORE INSERT ON erp.outbox FOR EACH ROW EXECUTE FUNCTION e2e_fail_p64_reservation_outbox();
        """)
        code, body = http_json("POST", reservation_path, {
            "requestId": failed_request_id, "quantity": "1", "uom": "EA",
        }, auth_headers)
        psql_exec("DROP TRIGGER e2e_fail_p64_reservation_outbox ON erp.outbox; DROP FUNCTION e2e_fail_p64_reservation_outbox();")
        check("Reservation/outbox insert failure rolls both rows back", code == 500
              and psql_scalar(f"SELECT COUNT(*) FROM erp.shipment_line_lot_reservations WHERE request_id='{failed_request_id}'") == "0"
              and psql_scalar(f"SELECT COUNT(*) FROM erp.outbox WHERE type='com.ax.erp.shipment-lot-reservation.created.v1' AND payload->>'requestId'='{failed_request_id}'") == "0",
              f"status={code} body={body}")

        reservation_request_id = str(uuid.uuid4())
        reserve_payload = {"requestId": reservation_request_id, "quantity": "10", "uom": "EA"}
        with ThreadPoolExecutor(max_workers=2) as executor:
            reserve_results = list(executor.map(
                lambda _: http_json("POST", reservation_path, reserve_payload, auth_headers),
                range(2),
            ))
        code, reservation = reserve_results[0]
        concurrent_replay_ok = all(result_code == 200 and body["reservationId"] == reservation["reservationId"]
                                   for result_code, body in reserve_results)
        check("Concurrent identical reservation request creates one stable allocation", code == 200 and concurrent_replay_ok
              and reservation["shipmentInstructionLineId"] == si_line_id
              and reservation["mesShipmentId"] == mes_shipment_id
              and reservation["status"] == "RESERVED"
              and [Decimal(str(a["reservedQty"])) for a in reservation["allocations"]] == [Decimal("4"), Decimal("6")],
              f"{code} {reserve_results}")
        reservation_id = reservation["reservationId"]
        evidence_count_sql = (
            "SELECT COUNT(*) FROM erp.outbox WHERE type='com.ax.erp.shipment-lot-reservation.created.v1' "
            f"AND payload->>'requestId'='{reservation_request_id}'"
        )
        evidence = json.loads(psql_scalar(
            "SELECT payload::text FROM erp.outbox WHERE type='com.ax.erp.shipment-lot-reservation.created.v1' "
            f"AND payload->>'requestId'='{reservation_request_id}'"
        ))
        check("FIFO allocation evidence contains immutable ERP line, reservation, WMS warehouse and LOT keys",
              evidence["shipmentInstructionLineId"] == si_line_id
              and evidence["shipmentInstructionVersion"] == int(psql_scalar(
                  f"SELECT si.version FROM erp.shipment_instructions si JOIN erp.shipment_instruction_lines sil "
                  f"ON sil.shipment_instruction_id=si.id WHERE sil.id='{si_line_id}'"
              ))
              and evidence["reservationId"] == reservation_id
              and evidence["mesShipmentId"] == mes_shipment_id
              and evidence["requestId"] == reservation_request_id
              and evidence["itemId"] == item_id
              and evidence["warehouseId"] == wh_id
              and evidence["warehouseCode"] == wh_code
              and evidence["companyCode"] == "AX01"
              and evidence["uom"] == "EA"
              and Decimal(evidence["requestedQty"]) == Decimal("10")
              and [Decimal(a["reservedQty"]) for a in evidence["allocations"]] == [Decimal("4"), Decimal("6")]
              and [a["lotNo"] for a in evidence["allocations"]] == [a["lotNo"] for a in reservation["allocations"]],
              json.dumps(evidence))
        check("Concurrent duplicate and identical replay create only one reservation evidence event",
              psql_scalar(evidence_count_sql) == "1", psql_scalar(evidence_count_sql))

        code, replay_reservation = http_json("POST", reservation_path, {
            "requestId": reservation_request_id, "quantity": "10", "uom": "EA",
        }, auth_headers)
        check("Same reservation request replays same immutable IDs", code == 200
              and replay_reservation["reservationId"] == reservation_id
              and [a["allocationId"] for a in replay_reservation["allocations"]] == [a["allocationId"] for a in reservation["allocations"]]
              and psql_scalar(evidence_count_sql) == "1",
              f"{code} {replay_reservation}")
        code, _ = http_json("POST", reservation_path, {
            "requestId": reservation_request_id, "quantity": "9", "uom": "EA",
        }, auth_headers)
        check("Changed reservation payload conflicts", code == 409, f"got {code}")
        code, _ = http_json("POST", reservation_path, {
            "requestId": str(uuid.uuid4()), "quantity": "1", "uom": "EA",
        }, auth_headers)
        check("Different request cannot exceed shipment line quantity cap", code == 409, f"got {code}")
        code, _ = http_json("POST", reservation_path, {
            "requestId": str(uuid.uuid4()), "quantity": "1", "uom": "EA",
        }, viewer_headers)
        check("Viewer cannot create LOT reservation", code == 403, f"got {code}")
        code, inventory_before_issue = http_json("GET", f"{base_url}/inventory?warehouseCode={wh_code}&itemId={item_id}", headers=auth_headers)
        check("Reservation does not post or decrement stock", code == 200
              and Decimal(str(inventory_before_issue[0]["qtyOnHand"])) == Decimal("10"), f"{code} {inventory_before_issue}")
        unreserved_event = {
            "id": str(uuid.uuid4()), "type": "wms.goods-issue.completed", "source": "urn:ax:wms",
            "time": now.isoformat(),
            "data": {"refType": "SHIPMENT_INSTRUCTION", "refId": si_line_id, "quantity": "1"},
        }
        code, _ = http_json("POST", f"{base_url}/internal/events/wms-goods-issue", unreserved_event, secret_headers)
        check("Legacy FIFO issue is blocked while line has active preallocation", code == 409, f"got {code}")

        dispatch_code, dispatch_body = http_json("POST", f"{base_url}/shipment-lot-reservations/{reservation_id}/begin-dispatch", {}, auth_headers)
        code, still_reserved = http_json("GET", f"{base_url}/shipment-lot-reservations/{reservation_id}", headers=auth_headers)
        check("ERP JWT alone cannot bypass the unconnected MES HOLD gate",
              dispatch_code == 409 and code == 200 and still_reserved["status"] == "RESERVED",
              f"begin-dispatch={dispatch_code} {dispatch_body}; state={code}/{still_reserved.get('status')}")
        # The line below simulates only the persisted result of a future authenticated
        # MES mTLS handoff so the ERP event-consumption contract can still be tested in isolation.
        psql_exec(
            "UPDATE erp.shipment_line_lot_reservations "
            f"SET status='DISPATCH_STARTED', dispatch_started_at=NOW() WHERE id='{reservation_id}'"
        )

        # A partial WMS goods issue must consume the reserved FIFO allocation, not re-plan LOTs.
        first_event_id = str(uuid.uuid4())
        gi_env = {
            "id": first_event_id, "type": "wms.goods-issue.completed", "source": "urn:ax:wms",
            "time": now.isoformat(),
            "data": {"refType": "SHIPMENT_INSTRUCTION", "refId": si_line_id, "quantity": "3", "reservationId": reservation_id},
        }
        code, body = http_json("POST", f"{base_url}/internal/events/wms-goods-issue", gi_env, secret_headers)
        check("Reserved partial goods issue applied", code == 200 and body == {"applied": True}, f"{code} {body}")
        code, partial = http_json("GET", f"{base_url}/shipment-lot-reservations/{reservation_id}", headers=auth_headers)
        check("Partial issue retains remaining reserved LOT quantities", code == 200 and partial["status"] == "PARTIALLY_ISSUED"
              and Decimal(str(partial["issuedQty"])) == Decimal("3")
              and [Decimal(str(a["issuedQty"])) for a in partial["allocations"]] == [Decimal("3"), Decimal("0")],
              f"{code} {partial}")
        code, body = http_json("POST", f"{base_url}/internal/events/wms-goods-issue", gi_env, secret_headers)
        check("Reserved goods-issue event replay ignored", code == 200 and body == {"applied": False}, f"{code} {body}")

        final_event = {
            "id": str(uuid.uuid4()), "type": "wms.goods-issue.completed", "source": "urn:ax:wms",
            "time": now.isoformat(),
            "data": {"refType": "SHIPMENT_INSTRUCTION", "refId": si_line_id, "quantity": "7", "reservationId": reservation_id},
        }
        code, body = http_json("POST", f"{base_url}/internal/events/wms-goods-issue", final_event, secret_headers)
        check("Reserved remainder completes FIFO issue", code == 200 and body == {"applied": True}, f"{code} {body}")
        code, committed = http_json("GET", f"{base_url}/shipment-lot-reservations/{reservation_id}", headers=auth_headers)
        check("Reservation commits at exact allocated quantity", code == 200 and committed["status"] == "COMMITTED"
              and Decimal(str(committed["issuedQty"])) == Decimal("10")
              and [Decimal(str(a["issuedQty"])) for a in committed["allocations"]] == [Decimal("4"), Decimal("6")],
              f"{code} {committed}")

        # Verify reserved LOT consumption & reconciliation
        consumptions = psql_scalar(f"SELECT COUNT(*) FROM erp.lot_consumptions;")
        check("Reserved FIFO consumption is split exactly across FIFO LOTs", consumptions == "3", f"got {consumptions}")
        code, recon = http_json("GET", f"{base_url}/lots/reconciliation", headers=auth_headers)
        check("LOT reconciliation consistent == true", code == 200 and len(recon) == 1 and recon[0]["consistent"] is True and Decimal(str(recon[0]["qtyOnHand"])) == Decimal("0"), f"{code} {recon}")

        # RBAC check: viewer cannot issue invoice
        code, _ = http_json("POST", f"{base_url}/invoices", {"salesOrderId": so_id}, viewer_headers)
        check("RBAC: viewer rejected on POST /invoices (403)", code == 403, f"got {code}")

        code, inv = http_json("POST", f"{base_url}/invoices", {"salesOrderId": so_id}, auth_headers)
        check("POST /invoices totalAmount == 10000", code == 201 and Decimal(str(inv["totalAmount"])) == Decimal("10000"), f"{code} {inv}")
        inv_id = inv["id"]

        check("BillingDue count=2 BILLED after split issue", psql_scalar(f"SELECT COUNT(*) || ':' || MIN(status) FROM erp.billing_dues WHERE sales_order_id = '{so_id}';") == "2:BILLED")
        check("ArEntry count=1 OPEN", psql_scalar(f"SELECT COUNT(*) || ':' || MIN(status) FROM erp.ar_entries WHERE invoice_id = '{inv_id}';") == "1:OPEN")
        check("RevenueRecognition count=1 10000.00", psql_scalar(f"SELECT COUNT(*) || ':' || SUM(amount)::numeric(18,2) FROM erp.revenue_recognitions WHERE invoice_id = '{inv_id}';") == "1:10000.00")

        # Wait for ax-erp-worker to relay all outbox rows including shipment-instruction.issued
        deadline = time.time() + 10.0
        unpublished = "99"
        while time.time() < deadline:
            unpublished = psql_scalar(
                "SELECT COUNT(*) FROM erp.outbox WHERE published_at IS NULL "
                "AND type <> 'com.ax.erp.shipment-lot-reservation.created.v1';"
            )
            mes_pending = psql_scalar(
                "SELECT COUNT(*) FROM erp.outbox WHERE type='com.ax.erp.shipment-instruction.issued.v1' "
                "AND mes_published_at IS NULL;"
            )
            reservation_pending = psql_scalar(
                "SELECT COUNT(*) FROM erp.outbox WHERE type='com.ax.erp.shipment-lot-reservation.created.v1' "
                "AND mes_published_at IS NULL;"
            )
            if p66_mes_api_dir:
                correlated = p66_mes_psql_scalar(
                    f"SELECT COUNT(*) FROM \"ErpShipmentInstructionCorrelation\" WHERE \"salesOrderId\"='{so_id}'"
                )
                mes_evidence = p66_mes_psql_scalar(
                    f"SELECT COUNT(*) FROM \"ErpShipmentLotReservationEvidence\" WHERE \"erpReservationId\"='{reservation_id}'"
                )
                receiver_ready = correlated == "1" and mes_evidence == "1"
            else:
                receiver_ready = len(relayed_events) >= 1 and len(mes_events) >= 3
            if unpublished == "0" and mes_pending == "0" and reservation_pending == "0" and receiver_ready:
                break
            time.sleep(0.2)
        check("Outbox worker drained all events (published_at set)", unpublished == "0", f"unpublished={unpublished}")
        check(
            "Legacy WMS relay receives the canonical versioned instruction contract",
            any(e["secret"] == INTERNAL_SECRET and e["body"]["type"] == "com.ax.erp.shipment-instruction.issued.v1"
                and e["body"]["specversion"] == "1.0" and e["body"]["datacontenttype"] == "application/json"
                and e["body"]["source"] == "/domains/erp" for e in relayed_events),
            str(relayed_events),
        )
        if p66_mes_api_dir:
            mes_instruction_count = p66_mes_psql_scalar(
                f"SELECT COUNT(*) FROM \"ErpShipmentInstructionCorrelation\" WHERE \"salesOrderId\"='{so_id}'"
            )
            mes_evidence = p66_mes_psql_scalar(
                f"SELECT COUNT(*) FROM \"ErpShipmentLotReservationEvidence\" WHERE \"erpReservationId\"='{reservation_id}'"
            )
            evidence_status = p66_mes_psql_scalar(
                f"SELECT \"status\" || ':' || \"pendingReason\" FROM \"ErpShipmentLotReservationEvidence\" WHERE \"erpReservationId\"='{reservation_id}'"
            )
            check("P66 exact ERP shipment instruction reached actual MES correlation inbox",
                  mes_instruction_count == "1", mes_instruction_count)
            check("P66 FIFO reservation reached actual MES durable evidence inbox",
                  mes_evidence == "1" and p66_mes_psql_scalar(
                      f"SELECT \"eventId\" = \"envelope\"->>'id' FROM \"ErpShipmentLotReservationEvidence\" WHERE \"erpReservationId\"='{reservation_id}'"
                  ) == "t", mes_evidence)
            check("WMS canonical warehouse UUID remains unproven and not dispatchable",
                  evidence_status == "PENDING:WMS_WAREHOUSE_UUID_PROJECTION_UNCONFIRMED",
                  evidence_status)
            check("MES created exactly one source-linked Shipment without stock allocation or dispatch",
                  p66_mes_psql_scalar(f'SELECT COUNT(*) FROM "ErpShipmentLineLink" WHERE "erpLineId"=\'{si_line_id}\' AND "shipmentId"=\'{mes_shipment_id}\'') == "1"
                  and p66_mes_psql_scalar('SELECT (SELECT COUNT(*) FROM "ShipmentLineAllocation") + (SELECT COUNT(*) FROM "ShipmentIssueReservation")') == "0")
            actual_envelope = json.loads(p66_mes_psql_scalar(
                f"SELECT \"envelope\"::text FROM \"ErpShipmentLotReservationEvidence\" WHERE \"erpReservationId\"='{reservation_id}'"
            ))
            check("P66 MES inbox stores the exact ERP CloudEvent identity and payload",
                  actual_envelope["type"] == "com.ax.erp.shipment-lot-reservation.created.v1"
                  and actual_envelope["source"] == "/domains/erp"
                  and actual_envelope["data"] == evidence,
                  json.dumps(actual_envelope))
            check("P66 actual ERP worker retries same event after MES durable response loss",
                  len(p66_proxy_events) >= 2
                  and p66_proxy_events[0]["body"] == p66_proxy_events[1]["body"]
                  and [e["backend_status"] for e in p66_proxy_events[:2]] == [202, 200]
                  and psql_scalar(
                      "SELECT (mes_attempts >= 2 AND mes_published_at IS NOT NULL)::text "
                      "FROM erp.outbox WHERE type='com.ax.erp.shipment-lot-reservation.created.v1' LIMIT 1"
                  ) == "true",
                  json.dumps(p66_proxy_events))
            replay_code, _ = http_json_mtls(actual_mes_reservation_url, actual_envelope, mes_identity_file, mes_ca_file)
            check("P66 exact same event replay is idempotently acknowledged by actual MES", replay_code == 200, str(replay_code))
            changed = json.loads(json.dumps(actual_envelope))
            changed["data"]["requestedQty"] = "11"
            changed["data"]["allocations"][0]["reservedQty"] = "5"
            conflict_code, _ = http_json_mtls(mes_reservation_url, changed, mes_identity_file, mes_ca_file)
            check("P66 changed payload under same event ID conflicts at actual MES", conflict_code == 409, str(conflict_code))
            print("P68 actual ERP Rust API/worker -> MES Nest mTLS cross-app E2E passed; one linked MES Shipment, no stock/dispatch applied")
        else:
            delivered = [e for e in mes_events if e["uris"] == ["spiffe://ax-erp/shipment-instruction"]
                         and e["path"] == "/internal/erp/shipment-instruction-issued"]
        if not p66_mes_api_dir:
            check("ERP MES relay uses verified mTLS service identity and exact P63 route",
                  len(delivered) >= 2, f"received={len(delivered)}")
            check("MES retry keeps identical event id and canonical payload after a 503",
                  len(delivered) >= 2 and delivered[0]["body"] == delivered[1]["body"]
                  and delivered[0]["body"]["specversion"] == "1.0"
                  and delivered[0]["body"]["type"] == "com.ax.erp.shipment-instruction.issued.v1"
                  and delivered[0]["body"]["source"] == "/domains/erp"
                  and delivered[0]["body"]["datacontenttype"] == "application/json",
                  str([e["body"] for e in delivered[:2]]))
        if not p66_mes_api_dir:
            check("MES outbox acknowledgement is recorded independently from WMS delivery",
                  psql_scalar(
                      "SELECT (mes_attempts >= 2 AND mes_published_at IS NOT NULL)::text "
                      "FROM erp.outbox WHERE type='com.ax.erp.shipment-instruction.issued.v1' LIMIT 1"
                  ) == "true", "MES delivery marker")
            reservation_deliveries = [e for e in mes_events
                                      if e["path"] == "/internal/erp/shipment-lot-reservation-created"
                                      and e["uris"] == ["spiffe://ax-erp/shipment-instruction"]]
            check("MES durably acknowledges exact reservation/LOT evidence through the separate mTLS route",
                  len(reservation_deliveries) == 1
                  and reservation_deliveries[0]["body"]["type"] == "com.ax.erp.shipment-lot-reservation.created.v1"
                  and reservation_deliveries[0]["body"]["source"] == "/domains/erp"
                  and reservation_deliveries[0]["body"]["data"] == evidence
                  and psql_scalar(
                      "SELECT (mes_attempts >= 1 AND mes_published_at IS NOT NULL)::text "
                      "FROM erp.outbox WHERE type='com.ax.erp.shipment-lot-reservation.created.v1' LIMIT 1"
                  ) == "true", str(reservation_deliveries))

        print("ALL FULL-LOOP O2C + MM + LOT/FIFO + RBAC + CANONICAL INSTRUCTION/RESERVATION OUTBOX + MES mTLS E2E CHECKS PASSED")
        return 0
    finally:
        for p in (unconfigured_api_proc, worker_proc, api_proc):
            if p is None:
                continue
            p.terminate()
            try:
                p.wait(timeout=5)
            except subprocess.TimeoutExpired:
                p.kill()
        mock_server.shutdown()
        if p66_proxy_server is not None:
            p66_proxy_server.shutdown()
            p66_proxy_server.server_close()
        if hasattr(mes_server, "shutdown"):
            mes_server.shutdown()
        else:
            mes_server.terminate()
            try:
                mes_server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                mes_server.kill()
        tls_tmp.cleanup()


if __name__ == "__main__":
    raise SystemExit(main())
