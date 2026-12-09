// 협력사 ASL 상태 정책(DEC-QMS-WEB-049).
import assert from "node:assert/strict";
import test from "node:test";
import { assertStatusChange, BLOCKING_STATUSES } from "../dist/supplier/supplier.policy.js";

test("status change: same status and return to CANDIDATE rejected", () => {
  assert.ok(assertStatusChange("APPROVED", "APPROVED"));
  assert.ok(assertStatusChange("APPROVED", "CANDIDATE"));
  assert.equal(assertStatusChange("CANDIDATE", "APPROVED"), null);
  assert.equal(assertStatusChange("HOLD", "CONDITIONAL"), null);
});
test("blocking statuses are HOLD and TERMINATED", () => {
  assert.deepEqual([...BLOCKING_STATUSES].sort(), ["HOLD", "TERMINATED"]);
});

import { CERT_WARN_DAYS, certState } from "../dist/supplier/supplier.policy.js";
const at = (iso) => new Date(`${iso}T09:00:00Z`);
test("certState: valid / expiring (<=90d) / expired (day after expiry)", () => {
  assert.equal(CERT_WARN_DAYS, 90);
  assert.equal(certState(at("2027-06-01"), at("2026-12-09")), "VALID");
  assert.equal(certState(at("2027-03-09"), at("2026-12-09")), "EXPIRING"); // 정확히 90일
  assert.equal(certState(at("2027-03-10"), at("2026-12-09")), "VALID");
  assert.equal(certState(at("2026-12-09"), at("2026-12-09")), "EXPIRING"); // 만료일 당일은 유효
  assert.equal(certState(at("2026-12-08"), at("2026-12-09")), "EXPIRED");
});

import { loadAppConfig } from "../dist/config/app-config.js";
test("config: portal realm is off unless OIDC_PORTAL_ISSUER is set; azp defaults to ax-qms-portal", () => {
  const off = loadAppConfig({ AUTH_MODE: "oidc" });
  assert.equal(off.oidcPortalIssuer, undefined);
  assert.deepEqual(off.oidcPortalAllowedAzp, ["ax-qms-portal"]);
  const on = loadAppConfig({ AUTH_MODE: "oidc", OIDC_PORTAL_ISSUER: "http://x/realms/p", OIDC_PORTAL_ALLOWED_AZP: "a, b" });
  assert.equal(on.oidcPortalIssuer, "http://x/realms/p");
  assert.deepEqual(on.oidcPortalAllowedAzp, ["a", "b"]);
});

test("config: empty portal azp falls back to default; same issuer rejected; production needs audience", () => {
  assert.deepEqual(loadAppConfig({ AUTH_MODE: "oidc", OIDC_PORTAL_ISSUER: "http://x/realms/p", OIDC_PORTAL_ALLOWED_AZP: " , " }).oidcPortalAllowedAzp, ["ax-qms-portal"]);
  assert.throws(() => loadAppConfig({ AUTH_MODE: "oidc", OIDC_ISSUER: "http://x/realms/a", OIDC_PORTAL_ISSUER: "http://x/realms/a" }), /must differ/);
  const prod = { AUTH_MODE: "oidc", NODE_ENV: "production", ARCHIVE_URL: "http://a", OIDC_ALLOWED_AZP: "web", DOCUMENT_STORAGE_DIR: "/d", OIDC_PORTAL_ISSUER: "http://x/realms/p" };
  assert.throws(() => loadAppConfig(prod), /OIDC_PORTAL_AUDIENCE/);
  assert.equal(loadAppConfig({ ...prod, OIDC_PORTAL_AUDIENCE: "qms" }).oidcPortalAudience, "qms");
});
