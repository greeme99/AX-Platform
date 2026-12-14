// 협력사 포털 업로드 정책(DEC-QMS-WEB-049-4).
import assert from "node:assert/strict";
import test from "node:test";
import { assertPortalExtension, MAX_ATTACHMENTS_PER_SCAR, PORTAL_MAX_BYTES, scarAttachmentKey } from "../dist/portal/portal.policy.js";

test("portal accepts only pdf/png/jpg/jpeg/xlsx", () => {
  for (const ext of ["pdf", "png", "jpg", "jpeg", "xlsx"]) assert.doesNotThrow(() => assertPortalExtension(ext));
  for (const ext of ["docx", "pptx", "txt", "exe", "svg", "html", ""]) assert.throws(() => assertPortalExtension(ext), /Portal accepts only/);
});
test("limits: 10MB per file, 20 per SCAR", () => {
  assert.equal(PORTAL_MAX_BYTES, 10 * 1024 * 1024);
  assert.equal(MAX_ATTACHMENTS_PER_SCAR, 20);
});
test("storage key is content-addressed and rejects malformed parts", () => {
  const id = "0190f5f8-7c20-7000-8000-00000000a004", hash = "a".repeat(64);
  assert.equal(scarAttachmentKey("1000", id, hash), `1000/scar/${id}/${hash}.bin`);
  assert.throws(() => scarAttachmentKey("../x", id, hash), /Invalid storage key/);
  assert.throws(() => scarAttachmentKey("1000", "not-a-uuid", hash), /Invalid storage key/);
  assert.throws(() => scarAttachmentKey("1000", id, "zz"), /Invalid storage key/);
});
