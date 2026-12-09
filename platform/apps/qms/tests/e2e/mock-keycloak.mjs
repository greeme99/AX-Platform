// 개발·검증 전용 Mock Keycloak(8081). RS256 서명 토큰·JWKS로 QMS API를 OIDC 모드로 구동한다. 운영·공유 환경 사용 금지.
import crypto from "node:crypto";
import http from "node:http";

const ISSUER = "http://localhost:8081/realms/ax-enterprise";
const BASE = "/realms/ax-enterprise/protocol/openid-connect";
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "mock-key-1";
const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, alg: "RS256", use: "sig" };

// 외부 포털(협력사·고객)용 별도 realm. 내부 realm과 서명 키가 달라 서로의 토큰을 검증할 수 없다.
const PARTNER_ISSUER = "http://localhost:8081/realms/ax-partners";
const PARTNER_CERTS = "/realms/ax-partners/protocol/openid-connect/certs";
const partnerKeys = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const PARTNER_KID = "mock-partner-key-1";
const partnerJwk = { ...partnerKeys.publicKey.export({ format: "jwk" }), kid: PARTNER_KID, alg: "RS256", use: "sig" };
function signPartner(q) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: q.get("iss") ?? PARTNER_ISSUER, sub: `partner-${q.get("user") ?? "user"}`, azp: q.get("azp") ?? "ax-qms-portal", aud: "account", typ: "Bearer", iat: now, exp: now + 900, jti: crypto.randomUUID(), preferred_username: q.get("user") ?? "user", company_code: q.get("company") ?? "1000" };
  if (q.get("supplier")) payload.supplier_code = q.get("supplier");
  if (q.get("customer")) payload.customer_code = q.get("customer");
  const head = b64({ alg: "RS256", typ: "JWT", kid: PARTNER_KID });
  const body = b64(payload);
  return `${head}.${body}.${crypto.sign("RSA-SHA256", Buffer.from(`${head}.${body}`), partnerKeys.privateKey).toString("base64url")}`;
}

const both = ["sys-qms", "sys-mes"];
const USERS = {
  greeme: { roles: ["qms:approver"], portal_roles: ["portal-admin"], entitled_systems: [] },
  "qms.engineer": { roles: ["qms:engineer"], entitled_systems: both },
  "qms.reviewer": { roles: ["qms:reviewer"], entitled_systems: both },
  "qms.approver": { roles: ["qms:approver"], entitled_systems: both },
  "qms.inspector": { roles: ["qms:inspector"], entitled_systems: both },
  "qms.effectiveness-reviewer": { roles: ["qms:effectiveness-reviewer"], entitled_systems: both },
  "qms.solo": { roles: ["qms:inspector"], entitled_systems: ["sys-qms"] },
  "qms.viewer": { roles: ["qms:viewer"], entitled_systems: both },
  // 3자 직무분리 위반 재현용(한 사람이 작성·검토·승인 역할을 모두 보유)
  "qms.allrounder": { roles: ["qms:engineer", "qms:reviewer", "qms:approver"], entitled_systems: both },
  // 측정자=신호 확인자 직무분리 재현용(검사원·엔지니어 겸직)
  "qms.lineengineer": { roles: ["qms:inspector", "qms:engineer"], entitled_systems: both },
};
const codes = new Map();
const refreshes = new Map();
const log = [];

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
function sign(user, azp, company = "1000") {
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: ISSUER, sub: `sub-${user}`, azp, aud: "account", typ: "Bearer", iat: now, exp: now + 900, jti: crypto.randomUUID(), preferred_username: user, company_code: company, plant_codes: ["P100"], portal_roles: [], ...USERS[user] };
  const head = b64({ alg: "RS256", typ: "JWT", kid: KID });
  const body = b64(payload);
  const signature = crypto.sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url");
  return `${head}.${body}.${signature}`;
}
function tokens(user, azp, company) {
  const refresh = crypto.randomUUID();
  refreshes.set(refresh, { user, azp });
  return { access_token: sign(user, azp, company), refresh_token: refresh, token_type: "Bearer", expires_in: 900 };
}
const cookieUser = (req) => /kc=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
function redirectWithCode(res, q, user) {
  const code = crypto.randomUUID();
  codes.set(code, { user, challenge: q.get("code_challenge"), redirect: q.get("redirect_uri"), client: q.get("client_id") });
  const url = new URL(q.get("redirect_uri"));
  url.searchParams.set("code", code); url.searchParams.set("state", q.get("state")); url.searchParams.set("session_state", "s");
  res.writeHead(302, { location: url.toString(), "set-cookie": `kc=${user}; Path=/` }); res.end();
}

http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    const url = new URL(req.url, "http://localhost:8081");
    res.setHeader("access-control-allow-origin", "http://localhost:3004");
    if (url.pathname === "/__log") { res.end(JSON.stringify(log)); return; }
    // 하네스용 direct grant 대체(ax-qms-api 토큰)
    if (url.pathname === "/__token") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(tokens(url.searchParams.get("user"), url.searchParams.get("azp") ?? "ax-qms-api", url.searchParams.get("company") ?? undefined))); return; }
    if (url.pathname === "/__set-session") { res.writeHead(302, { location: url.searchParams.get("next") ?? "http://localhost:3004/", "set-cookie": `kc=${url.searchParams.get("user")}; Path=/` }); res.end(); return; }
    if (url.pathname === "/__portal-token") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ access_token: signPartner(url.searchParams) })); return; }
    if (url.pathname === PARTNER_CERTS) { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ keys: [partnerJwk] })); return; }
    if (url.pathname === `${BASE}/certs`) { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ keys: [jwk] })); return; }
    if (url.pathname === `${BASE}/auth`) {
      const q = url.searchParams; const prompt = q.get("prompt") ?? "";
      log.push({ step: "auth", prompt, client: q.get("client_id"), session: cookieUser(req) ?? null });
      if (prompt === "none") {
        const user = cookieUser(req);
        if (user) return redirectWithCode(res, q, user);
        const back = new URL(q.get("redirect_uri")); back.searchParams.set("error", "login_required"); back.searchParams.set("state", q.get("state"));
        res.writeHead(302, { location: back.toString() }); res.end(); return;
      }
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`<html><body><h1 id="kc-title">Mock Keycloak 로그인 (prompt=${prompt || "기본"})</h1>${Object.keys(USERS).map((u) => `<a id="login-${u.replaceAll(".", "-")}" href="/login?user=${u}&${q.toString()}">${u}</a><br>`).join("")}</body></html>`);
      return;
    }
    if (url.pathname === "/login") return redirectWithCode(res, url.searchParams, url.searchParams.get("user"));
    if (url.pathname === `${BASE}/token` && req.method === "POST") {
      const form = new URLSearchParams(body); res.setHeader("content-type", "application/json");
      if (form.get("grant_type") === "authorization_code") {
        const entry = codes.get(form.get("code")); codes.delete(form.get("code"));
        const pkce = entry && crypto.createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") === entry.challenge;
        log.push({ step: "token", grant: "authorization_code", pkce: Boolean(pkce), user: entry?.user });
        if (!entry || !pkce || entry.redirect !== form.get("redirect_uri")) { res.statusCode = 400; res.end('{"error":"invalid_grant"}'); return; }
        res.end(JSON.stringify(tokens(entry.user, entry.client))); return;
      }
      if (form.get("grant_type") === "refresh_token") {
        const entry = refreshes.get(form.get("refresh_token")); refreshes.delete(form.get("refresh_token"));
        if (!entry) { res.statusCode = 400; res.end('{"error":"invalid_grant"}'); return; }
        res.end(JSON.stringify(tokens(entry.user, entry.azp))); return;
      }
    }
    if (url.pathname === `${BASE}/logout`) {
      res.writeHead(302, { location: url.searchParams.get("post_logout_redirect_uri") ?? "http://localhost:3004/", "set-cookie": "kc=; Path=/; Max-Age=0" }); res.end(); return;
    }
    res.statusCode = 404; res.end("not found");
  });
}).listen(8081, "127.0.0.1", () => console.log("mock keycloak (RS256) on 8081"));
