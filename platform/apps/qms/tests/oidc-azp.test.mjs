// QMS API가 허용된 OIDC 클라이언트(azp)의 토큰만 받는지 검증한다.
import assert from "node:assert/strict";
import test from "node:test";
import { UnauthorizedException } from "@nestjs/common";
import { loadAppConfig } from "../dist/config/app-config.js";
import { assertAllowedAzp, tokenAzp } from "../dist/auth/qms-auth.js";

const token = (payload) => `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;

test("allowed azp list is parsed from comma separated env", () => {
  assert.deepEqual(loadAppConfig({ AUTH_MODE: "dual", OIDC_ALLOWED_AZP: " ax-qms-web, ax-qms-api ,," }).oidcAllowedAzp, ["ax-qms-web", "ax-qms-api"]);
  assert.deepEqual(loadAppConfig({ AUTH_MODE: "dual" }).oidcAllowedAzp, []);
});

test("production OIDC mode refuses to start without an azp allow list", () => {
  assert.throws(() => loadAppConfig({ NODE_ENV: "production", AUTH_MODE: "oidc", ARCHIVE_URL: "http://archive" }), /OIDC_ALLOWED_AZP/);
  assert.doesNotThrow(() => loadAppConfig({ NODE_ENV: "production", AUTH_MODE: "oidc", ARCHIVE_URL: "http://archive", OIDC_ALLOWED_AZP: "ax-qms-web", DOCUMENT_STORAGE_DIR: "/data/qms-documents" }));
});

test("azp check is skipped when no list is configured", () => {
  assert.doesNotThrow(() => assertAllowedAzp(token({ azp: "anything" }), []));
});

test("tokens from other clients are rejected with 401", () => {
  assert.equal(tokenAzp(token({ azp: "ax-qms-web" })), "ax-qms-web");
  assert.doesNotThrow(() => assertAllowedAzp(token({ azp: "ax-qms-web" }), ["ax-qms-web", "ax-qms-api"]));
  for (const bad of [token({ azp: "ax-platform-web" }), token({}), "not-a-jwt"]) {
    assert.throws(() => assertAllowedAzp(bad, ["ax-qms-web"]), (error) => error instanceof UnauthorizedException && error.getStatus() === 401);
  }
});
