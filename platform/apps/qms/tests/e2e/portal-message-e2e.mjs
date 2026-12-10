// 협력사 알림(포털 수신함 + 메일, DEC-QMS-WEB-049-6)을 실 PostgreSQL·OIDC·Mock SMTP에서 검증한다. 실행 방법은 tests/e2e/README.md.
// 전제: mock-smtp(4025/4026), API에 SMTP_HOST·SMTP_FROM·PORTAL_MAIL_POLL_MS(≈1000)·PORTAL_MAIL_BACKOFF_MS(≈1000)·PORTAL_CERT_SCAN_MS(≈2000).
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const SMTP_LOG = process.env.MOCK_SMTP_LOG ?? "http://127.0.0.1:4026";
const internal = {};
const internalToken = async (user) => (internal[user] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=1000`)).json()).access_token);
const portalToken = async (supplier) => (await (await fetch(`${IDP}/__portal-token?${new URLSearchParams({ supplier })}`)).json()).access_token;
async function send(token, method, path, { body, version } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : null };
}
const call = async (user, ...rest) => send(await internalToken(user), ...rest);
const as = (supplier) => async (...rest) => send(await portalToken(supplier), ...rest);
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)}`); return r.body; };
const mails = async () => (await fetch(`${SMTP_LOG}/__log`)).json();
async function until(label, fn, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timeout: ${label}`); await new Promise((r) => setTimeout(r, 400)); }
}
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const S = `MS${run}`, T = `MT${run}`, mailS = `ms-${run.toLowerCase()}@supplier.example.test`;
const ps = as(S), pt = as(T);
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const DAY = 86400000;
const kinds = (inbox) => inbox.items.map((m) => m.kind);
const response = { containment: "격리", rootCause: "원인", correctiveAction: "조치" };
let scar;

await step("준비: 협력사 S(메일 있음)·T(메일 없음), 메일 기록 초기화", async () => {
  await fetch(`${SMTP_LOG}/__reset`);
  ok(await call("qms.engineer", "POST", "suppliers", { body: { code: S, name: `알림 ${S}`, contactEmail: mailS } }), "S");
  ok(await call("qms.engineer", "POST", "suppliers", { body: { code: T, name: `알림 ${T}` } }), "T");
});

await step("SCAR 발행 → S 수신함 알림, 타사·내부 토큰 격리", async () => {
  scar = ok(await call("qms.engineer", "POST", "scars", { body: { scarNo: `MSG-${run}`, supplierCode: S, title: `비밀제목-${run}`, description: "d", dueAt: iso(7 * DAY) } }), "scar");
  const inbox = ok(await ps("GET", "portal/messages"), "S inbox");
  assert.equal(inbox.unread, 1); assert.deepEqual(kinds(inbox), ["SCAR_ISSUED"]);
  assert.equal(inbox.items[0].link, `/scars/${scar.id}`);
  for (const k of ["companyCode", "supplierCode", "emailStatus", "dedupeKey", "emailLastError"]) assert.ok(!(k in inbox.items[0]), `leaked ${k}`);
  assert.equal(ok(await pt("GET", "portal/messages"), "T inbox").items.length, 0);
  await expect(401, call("qms.engineer", "GET", "portal/messages"), "internal token on portal");
  await expect(401, send(await portalToken(S), "GET", "supplier-messages"), "portal token on internal list");
});

await step("메일: 포털 링크만, 사건 내용·SCAR 번호·제목 없음, 수신자는 S 담당자 한 명", async () => {
  const mail = await until("mail to S", async () => (await mails()).find((m) => m.to.includes(mailS)));
  assert.deepEqual(mail.to, [mailS]); assert.equal(mail.from, "qms@ax.example.test");
  assert.match(mail.subject, /^\[AX-QMS\] 확인할 알림이 \d+건 있습니다$/);
  assert.match(mail.body, /https?:\/\/\S+\/portal/);
  for (const secret of [`MSG-${run}`, `비밀제목-${run}`, S]) assert.ok(!mail.body.includes(secret) && !mail.subject.includes(secret), `mail leaked ${secret}`);
  const row = await until("SENT", async () => (ok(await call("qms.viewer", "GET", `supplier-messages?supplierCode=${S}`), "list")).find((m) => m.emailStatus === "SENT"));
  assert.ok(row.emailSentAt);
});

await step("공지: 전체 대상은 S·T 수신함에 한 번씩, 연락처 없는 T는 메일 SKIPPED, 지정 공지는 대상만", async () => {
  const all = ok(await call("qms.engineer", "POST", "supplier-notices", { body: { title: `전체-${run}`, body: "본문" } }), "all");
  const only = ok(await call("qms.engineer", "POST", "supplier-notices", { body: { title: `S만-${run}`, body: "본문", supplierCode: S } }), "only S");
  const s = ok(await ps("GET", "portal/messages"), "S"); const t = ok(await pt("GET", "portal/messages"), "T");
  assert.equal(s.items.filter((m) => m.kind === "NOTICE").length, 2);
  assert.deepEqual(t.items.filter((m) => m.kind === "NOTICE").map((m) => m.title), [`공지: 전체-${run}`]);
  const skipped = await until("T skipped", async () => ok(await call("qms.viewer", "GET", `supplier-messages?supplierCode=${T}`), "T list").every((m) => m.emailStatus === "SKIPPED"));
  assert.ok(skipped);
  assert.ok(all.id && only.id);
});

await step("반려·종결 알림: 재응답 필요/종결이 수신함에 쌓인다", async () => {
  ok(await ps("POST", `portal/scars/${scar.id}/response`, { body: response, version: scar.version }), "respond");
  const cur = ok(await call("qms.engineer", "GET", `scars/${scar.id}`), "scar");
  const rejected = ok(await call("qms.reviewer", "POST", `scars/${scar.id}/review`, { body: { result: "REJECTED", comment: "근거 부족" }, version: cur.version }), "reject");
  assert.ok(kinds(ok(await ps("GET", "portal/messages"), "after reject")).includes("SCAR_REJECTED"));
  ok(await ps("POST", `portal/scars/${scar.id}/response`, { body: response, version: rejected.version }), "re-respond");
  const again = ok(await call("qms.engineer", "GET", `scars/${scar.id}`), "scar2");
  ok(await call("qms.reviewer", "POST", `scars/${scar.id}/review`, { body: { result: "ACCEPTED" }, version: again.version }), "accept");
  assert.ok(kinds(ok(await ps("GET", "portal/messages"), "after close")).includes("SCAR_CLOSED"));
});

await step("인증서 만료 알림: 임박·만료 각각 한 번, 스캔이 반복돼도 중복 없음, 갱신 후 새 만료일이면 새 알림", async () => {
  const sup = ok(await call("qms.engineer", "GET", `suppliers?q=${S}`), "find").find((x) => x.code === S);
  const cert = async (standard, certNo, issued, expires) => ok(await call("qms.engineer", "POST", `suppliers/${sup.id}/certificates`, { body: { standard, certNo, issuer: "KR", issuedOn: day(issued), expiresOn: day(expires) } }), `cert ${certNo}`);
  const a = await cert("ISO9001", `A-${run}`, -400, 30), b = await cert("IATF16949", `B-${run}`, -800, -5), c = await cert("ISO14001", `C-${run}`, -100, 400);
  assert.ok(a && b && c);
  const have = async () => kinds(ok(await ps("GET", "portal/messages"), "inbox")).filter((k) => k.startsWith("CERT_"));
  await until("cert alerts", async () => (await have()).length >= 2);
  await new Promise((r) => setTimeout(r, 5000)); // 스캔 2회 이상
  assert.deepEqual((await have()).sort(), ["CERT_EXPIRED", "CERT_EXPIRING"]);
  ok(await call("qms.engineer", "PATCH", `supplier-certificates/${b.id}`, { body: { expiresOn: day(20) }, version: b.version }), "renew to expiring");
  await until("renewed alert", async () => (await have()).length >= 3);
  assert.deepEqual((await have()).sort(), ["CERT_EXPIRED", "CERT_EXPIRING", "CERT_EXPIRING"]);
});

await step("읽음 처리: 본인 것만, 재호출은 처음 읽은 시각 유지, 전체 읽음", async () => {
  const inbox = ok(await ps("GET", "portal/messages"), "inbox"); const first = inbox.items[0];
  await expect(404, pt("POST", `portal/messages/${first.id}/read`), "T reads S message");
  await expect(404, ps("POST", `portal/messages/${crypto.randomUUID()}/read`), "unknown id");
  const r1 = ok(await ps("POST", `portal/messages/${first.id}/read`), "read"); assert.ok(r1.readAt);
  const r2 = ok(await ps("POST", `portal/messages/${first.id}/read`), "read again"); assert.equal(r2.readAt, r1.readAt);
  assert.equal(ok(await ps("GET", "portal/messages"), "unread").unread, inbox.unread - 1);
  ok(await ps("POST", "portal/messages/read-all"), "read all");
  assert.equal(ok(await ps("GET", "portal/messages"), "none").unread, 0);
  assert.ok(ok(await pt("GET", "portal/messages"), "T untouched").unread > 0);
});

await step("메일 실패는 백오프 재시도 후 전송, 오류에 수신 주소 미노출", async () => {
  await fetch(`${SMTP_LOG}/__reset`); await fetch(`${SMTP_LOG}/__fail?n=1`);
  const s2 = ok(await call("qms.engineer", "POST", "scars", { body: { scarNo: `MSG2-${run}`, supplierCode: S, title: "재시도", description: "d", dueAt: iso(7 * DAY) } }), "scar2");
  const retried = await until("retry", async () => ok(await call("qms.viewer", "GET", `supplier-messages?supplierCode=${S}`), "list").find((m) => m.link === `/scars/${s2.id}` && m.emailAttempts >= 2 && m.emailStatus === "SENT"), 30_000);
  assert.equal(retried.emailLastError, null);
  assert.ok((await mails()).some((m) => m.to.includes(mailS)));
  const everything = JSON.stringify(ok(await call("qms.viewer", "GET", `supplier-messages?supplierCode=${S}`), "list"));
  assert.ok(!everything.includes(mailS));
});

console.log(`portal message e2e: ${passed} steps passed`);
