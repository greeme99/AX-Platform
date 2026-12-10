// 협력사 알림 폴링(DEC-QMS-WEB-049-6): 인증서 만료 스캔 + 대기 중인 메일 발송. SMTP가 꺼져 있어도 스캔(수신함)은 돈다.
// 메일은 협력사별 1통으로 묶고, 연락처가 없거나 해지된 협력사는 SKIPPED. 실패는 백오프 재시도, 한도를 넘으면 FAILED.
// 7일이 지난 대기 건은 보내지 않고 SKIPPED로 닫는다(SMTP를 나중에 켰을 때 옛 알림 폭주 방지).
import { Injectable, Logger } from "@nestjs/common";
import { nextDelayMs, sanitizeError } from "../notification/notification.policy";
import { PrismaService } from "../prisma/prisma";
import { loadMailConfig, sendMail } from "./mailer";
import { SupplierMessageService } from "./message.service";

const WINDOW_MS = 7 * 86_400_000;
const LEASE_MS = 120_000;

@Injectable()
export class SupplierMessageRelay {
  private readonly logger = new Logger(SupplierMessageRelay.name);
  private readonly mail = loadMailConfig();
  private running = false;
  private lastWarningAt = 0;
  private lastScanAt = 0;
  private readonly scanMs = Math.max(1000, Number(process.env.PORTAL_CERT_SCAN_MS) || 600_000);

  constructor(private readonly prisma: PrismaService, private readonly messages: SupplierMessageService) {}

  get pollMs() { return this.mail?.pollMs ?? 60_000; }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      // 만료 스캔은 하루 단위 상태라 기본 10분에 한 번이면 충분하다(첫 호출 포함, PORTAL_CERT_SCAN_MS로 조정).
      if (Date.now() - this.lastScanAt >= this.scanMs) { await this.messages.scanCertificates(); this.lastScanAt = Date.now(); }
      await this.prisma.supplierMessage.updateMany({ where: { emailStatus: "PENDING", createdAt: { lt: new Date(Date.now() - WINDOW_MS) } }, data: { emailStatus: "SKIPPED" } });
      if (!this.mail) {
        if (Date.now() - this.lastWarningAt >= 600_000) { this.logger.warn("SMTP_HOST/SMTP_FROM are not set. Supplier e-mail is disabled (portal inbox only)."); this.lastWarningAt = Date.now(); }
        return;
      }
      await this.deliver(this.mail);
    } catch (error) {
      this.logger.error(`Supplier message tick failed: ${sanitizeError(error)}`);
    } finally { this.running = false; }
  }

  private async deliver(mail: NonNullable<typeof this.mail>) {
    const due = await this.prisma.supplierMessage.findMany({ where: { emailStatus: "PENDING", emailNextAt: { lte: new Date() } }, orderBy: { emailNextAt: "asc" }, take: 200, select: { id: true, companyCode: true, supplierCode: true, emailAttempts: true, emailNextAt: true } });
    const groups = new Map<string, typeof due>();
    for (const row of due) { const key = `${row.companyCode}\0${row.supplierCode}`; groups.set(key, [...(groups.get(key) ?? []), row]); }
    for (const rows of groups.values()) {
      const { companyCode, supplierCode } = rows[0];
      const ids = rows.map((r) => r.id);
      const supplier = await this.prisma.supplier.findFirst({ where: { companyCode, code: supplierCode }, select: { contactEmail: true, status: true } });
      if (!supplier?.contactEmail || supplier.status === "TERMINATED") { await this.prisma.supplierMessage.updateMany({ where: { id: { in: ids }, emailStatus: "PENDING" }, data: { emailStatus: "SKIPPED" } }); continue; }
      // 선점: 같은 대기 시각을 본 한 인스턴스만 보낸다.
      const claimed = await this.prisma.supplierMessage.updateMany({ where: { id: { in: ids }, emailStatus: "PENDING", emailNextAt: { in: rows.map((r) => r.emailNextAt) } }, data: { emailNextAt: new Date(Date.now() + LEASE_MS) } });
      if (claimed.count !== ids.length) continue;
      try {
        await sendMail(mail, supplier.contactEmail, `[AX-QMS] 확인할 알림이 ${ids.length}건 있습니다`, `포털에서 새 알림을 확인하세요.\n${mail.portalUrl}\n\n이 메일에는 상세 내용이 포함되어 있지 않습니다.`);
      } catch (error) {
        const attempts = Math.max(...rows.map((r) => r.emailAttempts)) + 1; const delay = nextDelayMs(attempts, mail.backoffMs);
        // 네트워크 오류 문장에는 IP·포트가 섞이므로 SMTP 응답 요약이나 오류 코드만 저장한다.
        const detail = error instanceof Error && /^(SMTP|Invalid)/.test(error.message) ? error.message : ((error as NodeJS.ErrnoException)?.code ?? "SMTP error");
        const lastError = sanitizeError(detail, [mail.password, mail.user, supplier.contactEmail]);
        this.logger.warn(`Supplier mail failed supplier=${supplierCode} attempts=${attempts}: ${lastError}`);
        await this.prisma.supplierMessage.updateMany({ where: { id: { in: ids }, emailStatus: "PENDING" }, data: { emailAttempts: attempts, emailLastError: lastError, emailStatus: delay === null ? "FAILED" : "PENDING", emailNextAt: new Date(Date.now() + (delay ?? 0)) } });
        continue;
      }
      // 전송은 끝났으므로 기록 실패가 재발송으로 이어지지 않게 분리한다(실패 시 lease 만료 후 재시도될 수 있음 — 최소 1회 전달).
      await this.prisma.supplierMessage.updateMany({ where: { id: { in: ids }, emailStatus: "PENDING" }, data: { emailStatus: "SENT", emailSentAt: new Date(), emailAttempts: { increment: 1 }, emailLastError: null } })
        .catch((error: unknown) => this.logger.error(`Supplier mail sent but status update failed supplier=${supplierCode}: ${sanitizeError(error)}`));
    }
  }
}
