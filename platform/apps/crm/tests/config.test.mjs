// CRM 운영 설정이 승인되지 않은 인증·Broker·AI Mode를 차단하는지 검증한다.
import assert from "node:assert/strict";
import test from "node:test";
import { loadAppConfig } from "../dist/config/app-config.js";

test("production forbids dual authentication", () => assert.throws(() => loadAppConfig({ NODE_ENV: "production", AUTH_MODE: "dual" }), /forbidden/));
test("production requires an Event Archive URL", () => assert.throws(() => loadAppConfig({ NODE_ENV: "production", AUTH_MODE: "oidc" }), /ARCHIVE_URL/));
test("unapproved live broker and AI modes are rejected", () => {
  assert.throws(() => loadAppConfig({ OUTBOX_TRANSPORT: "kafka" }), /log or shadow/);
  assert.throws(() => loadAppConfig({ AI_MODE: "live" }), /disabled or mock/);
});
test("approved development defaults stay shadow and mock", () => {
  const config = loadAppConfig({ AUTH_MODE: "dual" }); assert.equal(config.outboxTransport, "shadow"); assert.equal(config.aiMode, "mock");
});

test("CRM defaults to the assigned non-conflicting port", () => {
  assert.equal(loadAppConfig({ AUTH_MODE: "dual" }).port, 4060);
});
