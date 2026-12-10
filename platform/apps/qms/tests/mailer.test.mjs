// 협력사 메일 설정·주소 검증(DEC-QMS-WEB-049-6).
import assert from "node:assert/strict";
import test from "node:test";
import { isMailbox, loadMailConfig, sendMail } from "../dist/supplier/mailer.js";

test("mail is off unless SMTP_HOST and a valid SMTP_FROM are set", () => {
  assert.equal(loadMailConfig({}), undefined);
  assert.equal(loadMailConfig({ SMTP_HOST: "smtp.local" }), undefined);
  assert.equal(loadMailConfig({ SMTP_HOST: "smtp.local", SMTP_FROM: "not-an-address" }), undefined);
  const cfg = loadMailConfig({ SMTP_HOST: "smtp.local", SMTP_FROM: "qms@ax.test", QMS_WEB_BASE_URL: "https://qms.ax.test/" });
  assert.equal(cfg.port, 587); assert.equal(cfg.secure, "none"); assert.equal(cfg.portalUrl, "https://qms.ax.test/portal");
});
test("config clamps bad numbers; unknown security mode disables mail", () => {
  const cfg = loadMailConfig({ SMTP_HOST: "h", SMTP_FROM: "a@b.co", SMTP_PORT: "99999", PORTAL_MAIL_POLL_MS: "5", PORTAL_BASE_URL: "https://p.ax.test/x/" });
  assert.equal(cfg.port, 587); assert.equal(cfg.secure, "none"); assert.equal(cfg.pollMs, 60_000); assert.equal(cfg.portalUrl, "https://p.ax.test/x");
  assert.equal(loadMailConfig({ SMTP_HOST: "h", SMTP_FROM: "a@b.co", SMTP_SECURE: "starttls" }).secure, "starttls");
  assert.equal(loadMailConfig({ SMTP_HOST: "h", SMTP_FROM: "a@b.co", SMTP_SECURE: "StartTLS" }).secure, "starttls");
  // 알 수 없는 보안 모드는 평문으로 떨어지지 않고 메일을 끈다.
  assert.equal(loadMailConfig({ SMTP_HOST: "h", SMTP_FROM: "a@b.co", SMTP_SECURE: "ssl" }), undefined);
});
test("mailbox check rejects header-injection and malformed addresses", () => {
  for (const ok of ["a@b.co", "first.last+tag@sub.example.com"]) assert.equal(isMailbox(ok), true);
  for (const bad of ["a@b", "a b@c.co", "a@b.co\r\nBcc: x@y.co", "<a@b.co>", "a@b.co,c@d.co", "", "a@".padEnd(260, "x")]) assert.equal(isMailbox(bad), false, bad);
});
test("sendMail refuses a bad recipient or subject before connecting", async () => {
  const cfg = loadMailConfig({ SMTP_HOST: "127.0.0.1", SMTP_PORT: "1", SMTP_FROM: "qms@ax.test" });
  await assert.rejects(sendMail(cfg, "x\r\nBcc: y@z.co", "s", "b"), /Invalid recipient/);
  await assert.rejects(sendMail(cfg, "a@b.co", "s\r\nBcc: y@z.co", "b"), /Invalid subject/);
});
