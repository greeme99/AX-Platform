// QMS 운영 기동이 Event Archive URL 누락을 차단하는지 검증한다.
import assert from "node:assert/strict";
import test from "node:test";
import { loadAppConfig } from "../dist/config/app-config.js";

test("production requires an Event Archive URL", () => {
  assert.throws(() => loadAppConfig({ NODE_ENV: "production", AUTH_MODE: "oidc", OUTBOX_TRANSPORT: "log" }), /ARCHIVE_URL/);
});

test("QMS defaults to the assigned non-conflicting port", () => {
  assert.equal(loadAppConfig({ AUTH_MODE: "dual", OUTBOX_TRANSPORT: "log" }).port, 4070);
});
