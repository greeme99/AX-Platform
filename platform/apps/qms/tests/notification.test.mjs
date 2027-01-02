// 알림 메시지 최소 정보, 백오프, 요약 키, 오류 정제를 검증한다(P10, DEC-QMS-WEB-036).
import assert from "node:assert/strict";
import test from "node:test";
import { loadNotifyConfig, enabledChannels } from "../dist/notification/notification.channels.js";
import { buildDigest, buildMessage, DEFAULT_EVENTS, digestKey, initialStatus, MAX_ATTEMPTS, nextDelayMs, sanitizeError } from "../dist/notification/notification.policy.js";

const ID = "0190f5f8-7c20-7000-8000-00000000a001";
const BASE = "http://localhost:3004";

test("message carries only kind, record id, status and link, never description or person ids", () => {
  const data = { nonconformanceId: ID, inspectionLotId: ID, description: "SECRET-DESC", ownerId: "user-42", raisedBy: "kim", companyCode: "1000", disposition: "SECRET-DISP" };
  for (const type of DEFAULT_EVENTS) {
    const msg = buildMessage(type, { ...data, specificationId: ID, capaId: ID, complaintId: ID, breakdownId: ID, pfmeaActionId: ID, auditPlanId: ID, decision: "FAIL" }, BASE);
    assert.ok(msg, type);
    assert.ok(msg.text.includes(ID) && msg.text.includes(BASE) && msg.text.startsWith("[AX-QMS]"), msg.text);
    for (const leak of ["SECRET-DESC", "SECRET-DISP", "user-42", "kim", "1000"]) assert.ok(!msg.text.includes(leak), `${type} leaks ${leak}`);
  }
  assert.equal(buildMessage("com.ax.qms.nonconformance.raised.v1", data, BASE).text, `[AX-QMS] 부적합 발행 | 기록: ${ID} | 상태: 발행 | ${BASE}/nonconformances/${ID}`);
});

test("unknown event is skipped, bad ids and free-text decisions are not echoed", () => {
  assert.equal(buildMessage("com.ax.other.v1", {}, BASE), null);
  const msg = buildMessage("com.ax.qms.inspection.completed.v1", { inspectionLotId: "<script>", decision: "free text" }, BASE);
  assert.equal(msg.recordRef, null);
  assert.ok(!msg.text.includes("script") && !msg.text.includes("free text"));
});

test("backoff doubles 1,2,4,8,16 minutes and the 6th failure (5th retry) is final", () => {
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => nextDelayMs(n)), [60_000, 120_000, 240_000, 480_000, 960_000]);
  assert.equal(nextDelayMs(MAX_ATTEMPTS), null);
  assert.equal(nextDelayMs(9), null);
  assert.equal(nextDelayMs(3, 10), 40);
});

test("digest key is per date and company, and zero counts are omitted", () => {
  assert.equal(digestKey("2026-12-04", "1000"), "digest:2026-12-04:1000");
  const zero = { actionOverdue: 0, capaActionOverdue: 0, calibrationSoon: 0, calibrationExpired: 0, reliabilityOverdue: 0, trainingIssues: 0 };
  assert.equal(buildDigest(zero, BASE), null);
  const text = buildDigest({ ...zero, actionOverdue: 2, calibrationSoon: 1 }, BASE);
  assert.match(text, /조치 기한 초과 2건/);
  assert.match(text, /7일 이내 1건/);
  assert.match(text, /신뢰성 시험 초과 0건/);
  // 신뢰성 초과만 있어도 발송 대상이며 문구는 '신뢰성 시험 초과 N건'
  assert.match(buildDigest({ ...zero, reliabilityOverdue: 3 }, BASE), /신뢰성 시험 초과 3건/);
  // 교육 건수는 0이면 문구 생략, 1건 이상이면 발송 대상이며 '교육 만료·재교육 N건'(사람 이름 없음)
  assert.doesNotMatch(text, /교육/);
  assert.match(buildDigest({ ...zero, trainingIssues: 4 }, BASE), /교육 만료·재교육 4건/);
});

test("error text drops urls, bot tokens and known secrets and is capped at 200 chars", () => {
  const token = "123456:ABC-def_GHI";
  const hook = "https://hooks.example.com/services/T000/B000/XXXX";
  const err = new Error(`connect failed ${hook} and https://api.telegram.org/bot${token}/sendMessage with ${token}`);
  const out = sanitizeError(err, [token, hook]);
  assert.ok(!out.includes(token) && !out.includes("hooks.example.com") && !out.includes("XXXX") && !out.includes("telegram.org"), out);
  assert.equal(sanitizeError(new Error("x".repeat(500))).length, 200);
  assert.ok(!sanitizeError(new Error(`bot${token}/x`)).includes(token));
});

test("channels are enabled only when fully configured; defaults apply", () => {
  const empty = loadNotifyConfig({});
  assert.deepEqual(enabledChannels(empty), []);
  assert.deepEqual(empty.events, [...DEFAULT_EVENTS]);
  assert.equal(empty.pollMs, 30_000); assert.equal(empty.digestHour, 8); assert.equal(empty.backoffBaseMs, 60_000);
  assert.equal(empty.telegramBase, "https://api.telegram.org");
  assert.deepEqual(enabledChannels(loadNotifyConfig({ NOTIFY_TELEGRAM_BOT_TOKEN: "t" })), []);
  const both = loadNotifyConfig({ NOTIFY_SLACK_WEBHOOK_URL: "http://x", NOTIFY_TELEGRAM_BOT_TOKEN: "t", NOTIFY_TELEGRAM_CHAT_ID: "1", NOTIFY_EVENTS: " a , b ", NOTIFY_DIGEST_HOUR: "99" });
  assert.deepEqual(enabledChannels(both), ["SLACK", "TELEGRAM"]);
  assert.deepEqual(both.events, ["a", "b"]);
  assert.equal(both.digestHour, 8);
});

test("first boot skips events created before process start (DEC-040)", () => {
  const boot = new Date("2026-12-08T09:00:00Z");
  assert.equal(initialStatus(true, new Date("2026-12-08T08:59:59Z"), boot), "SKIPPED");
  assert.equal(initialStatus(true, new Date("2026-12-08T09:00:01Z"), boot), "PENDING");
  assert.equal(initialStatus(false, new Date("2026-12-01T00:00:00Z"), boot), "PENDING");
});

test("subscriptionAllows keeps the legacy broadcast without rows and filters by enabled subscriptions", async () => {
  const { subscriptionAllows, SUBSCRIBABLE_EVENTS } = await import("../dist/notification/notification.policy.js");
  const E = "com.ax.qms.nonconformance.raised.v1";
  assert.equal(subscriptionAllows([], E, "SLACK"), true);
  const rows = [{ eventType: E, channel: "TELEGRAM", enabled: true }, { eventType: E, channel: "SLACK", enabled: false }];
  assert.equal(subscriptionAllows(rows, E, "TELEGRAM"), true);
  assert.equal(subscriptionAllows(rows, E, "SLACK"), false, "disabled");
  assert.equal(subscriptionAllows(rows, "com.ax.qms.capa.completed.v1", "TELEGRAM"), false, "not subscribed");
  assert.equal(subscriptionAllows([...rows, { eventType: E, channel: "SLACK", enabled: true }], E, "SLACK"), true, "any enabled subscriber is enough");
  assert.ok(SUBSCRIBABLE_EVENTS.includes(E) && SUBSCRIBABLE_EVENTS.includes("digest.daily"));
});

test("escalation levels follow the day thresholds and keys are stable per level", async () => {
  const { parseEscalationDays, escalationLevel, escalationKey, buildEscalation } = await import("../dist/notification/notification.policy.js");
  assert.deepEqual(parseEscalationDays(undefined), [1, 7, 14]);
  assert.deepEqual(parseEscalationDays("2, 5,30"), [2, 5, 30]);
  for (const bad of ["7,1", "0,5", "1,1", "a", "1,2,3,4,5,6", "1.5", "400"]) assert.deepEqual(parseEscalationDays(bad), [1, 7, 14], bad);
  const d = [1, 7, 14];
  assert.deepEqual([0, 1, 6, 7, 13, 14, 90].map((n) => escalationLevel(n, d)), [0, 1, 1, 2, 2, 3, 3]);
  assert.equal(escalationKey("CAPA_ACTION", "abc", 2), "escalation:CAPA_ACTION:abc:L2");
  assert.notEqual(escalationKey("CAPA_ACTION", "abc", 1), escalationKey("CAPA_ACTION", "abc", 2));
  const m = buildEscalation("CAPA_ACTION", 3, 20, { id: "act-1", capaId: "capa-1" }, "http://web");
  assert.ok(m.includes("에스컬레이션 3단계") && m.includes("20일 초과") && m.includes("http://web/capas/capa-1") && m.includes("act-1"));
  assert.ok(buildEscalation("QUALITY_ACTION", 1, 1, { id: "q1" }, "http://web").includes("http://web/actions/q1"));
});

test("신규 이벤트·인증서 만료·옵트인 구독 판정 (DEC-056-3)", async () => {
  const { buildMessage, subscriptionAllows, certState, certKey, buildCertExpiry, OPT_IN_EVENTS, SUBSCRIBABLE_EVENTS, CERT_EXPIRY_EVENT } = await import("../dist/notification/notification.policy.js");
  const ID1 = "0190f5f8-7c20-7000-8000-00000000a001";
  for (const [type, label, path] of [["com.ax.qms.maintenance-breakdown.reported.v1", "설비 고장 접수", "maintenance/breakdowns"], ["com.ax.qms.pfmea-action.created.v1", "PFMEA 개선 조치 등록", "pfmea-actions"], ["com.ax.qms.internal-audit.closed.v1", "내부감사 종결", "audit-plans"]]) {
    const field = { "com.ax.qms.maintenance-breakdown.reported.v1": "breakdownId", "com.ax.qms.pfmea-action.created.v1": "pfmeaActionId", "com.ax.qms.internal-audit.closed.v1": "auditPlanId" }[type];
    const m = buildMessage(type, { [field]: ID1, description: "비밀" }, "http://web");
    assert.ok(m.text.includes(label) && m.text.includes(`http://web/${path}/${ID1}`) && !m.text.includes("비밀"), type);
    assert.ok(OPT_IN_EVENTS.has(type) && SUBSCRIBABLE_EVENTS.includes(type));
    assert.equal(subscriptionAllows([], type, "SLACK"), false, "옵트인 이벤트는 구독 없는 회사에서 SKIPPED");
    assert.equal(subscriptionAllows([{ eventType: type, channel: "SLACK", enabled: true }], type, "SLACK"), true);
    assert.equal(subscriptionAllows([{ eventType: type, channel: "SLACK", enabled: true }], type, "TELEGRAM"), false);
  }
  assert.equal(subscriptionAllows([], "com.ax.qms.capa.completed.v1", "SLACK"), true, "기존 이벤트는 구독 없으면 그대로 전송");
  const today = new Date("2026-12-16"); const d = (n) => new Date(today.getTime() + n * 86_400_000);
  assert.deepEqual([-1, 0, 30, 31].map((n) => certState(d(n), today)), ["EXPIRED", "SOON", "SOON", null]);
  assert.equal(certKey("c1", "SOON"), "certexp:c1:SOON");
  assert.ok(SUBSCRIBABLE_EVENTS.includes(CERT_EXPIRY_EVENT));
  const text = buildCertExpiry("EXPIRED", { id: "c1", supplierId: "s1", standard: "ISO9001", expiresOn: new Date("2026-12-01") }, "http://web");
  assert.ok(text.includes("만료 |") && text.includes("ISO9001") && text.includes("2026-12-01") && text.includes("http://web/suppliers/s1"));
});
