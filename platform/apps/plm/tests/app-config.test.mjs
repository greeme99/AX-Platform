// AX-PLM 실행 설정의 안전 기본값과 Production 차단 규칙을 검증한다.
import assert from "node:assert/strict";
import test from "node:test";
import { loadAppConfig } from "../dist/config/app-config.js";

test("uses PLM defaults", () => {
  const config = loadAppConfig({});
  assert.equal(config.port, 4040);
  assert.equal(config.authMode, "oidc");
  assert.equal(config.outboxTransport, "log");
});

test("rejects dual auth in production", () => {
  assert.throws(() => loadAppConfig({ NODE_ENV: "production", AUTH_MODE: "dual" }), /forbidden in production/);
});

test("accepts the approved development HTTP Outbox transport", () => {
  const config = loadAppConfig({
    OUTBOX_TRANSPORT: "http",
    OUTBOX_HTTP_REVISION_RELEASED_URL: "http://localhost:4000/api/internal/events/plm-revision-released",
  });
  assert.equal(config.outboxTransport, "http");
  assert.equal(config.outboxHttpRevisionReleasedUrl, "http://localhost:4000/api/internal/events/plm-revision-released");
});

test("requires a MES target URL and production MDM relay service-account configuration", () => {
  assert.throws(() => loadAppConfig({ OUTBOX_TRANSPORT: "http" }), /OUTBOX_HTTP_REVISION_RELEASED_URL/);
  assert.throws(() => loadAppConfig({
    NODE_ENV: "production",
    OUTBOX_TRANSPORT: "http",
    OUTBOX_HTTP_REVISION_RELEASED_URL: "http://localhost:4000/api/internal/events/plm-revision-released",
  }), /MDM relay configuration/);
  const config = loadAppConfig({
    NODE_ENV: "production",
    OUTBOX_TRANSPORT: "http",
    OUTBOX_HTTP_REVISION_RELEASED_URL: "http://localhost:4000/api/internal/events/plm-revision-released",
    OUTBOX_HTTP_MDM_ITEM_PROJECTION_URL: "http://localhost:4010/api/v1/internal/plm/item-projection",
    MDM_RELAY_TOKEN_URL: "http://localhost:8081/realms/ax-enterprise/protocol/openid-connect/token",
    MDM_RELAY_CLIENT_ID: "svc-plm-relay",
    MDM_RELAY_CLIENT_SECRET: "test-secret",
    ARCHIVE_URL: "http://localhost:4050/api/v1/internal/events/archive",
  });
  assert.equal(config.mdmRelayClientId, "svc-plm-relay");
  assert.equal(config.archiveUrl, "http://localhost:4050/api/v1/internal/events/archive");
});
