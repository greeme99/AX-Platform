// 고객 불만 SLA 알림(DEC-QMS-WEB-050-6). 접수 시각 + 고객 SLA 일수(응답·봉쇄·8D 보고)를 서버가 계산해 임박(24시간 이내)·초과를 알린다.
// 한 행이 사내 수신함 항목이자 고객 메일 대기열이다. 고객에게는 "확인할 알림 N건 + 포털 링크"만 보내고 내용·기한은 싣지 않는다.
// dedupeKey(불만·마일스톤·상태)로 스캔을 몇 번 돌려도 같은 상태는 한 번만 알린다. 임박 → 초과로 바뀌면 새 알림이 생긴다.
// ponytail: 메일 링크는 협력사 메일과 같은 PORTAL_URL을 쓴다(고객 포털 전용 URL·UI는 후속). 고객 메일은 포털에 보이는 불만만.
import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import type { ActorContext } from "../auth/qms-auth";
import { nextDelayMs, sanitizeError } from "../notification/notification.policy";
import { PrismaService } from "../prisma/prisma";
import { loadMailConfig, sendMail } from "../supplier/mailer";
import { parseSla, slaMilestones } from "./customer.policy";

const WINDOW_MS = 7 * 86_400_000;
const LEASE_MS = 120_000;
const LOOKBACK_MS = 90 * 86_400_000;
const FIELDS = { id: true, complaintId: true, complaintNo: true, customerCode: true, milestone: true, state: true, dueAt: true, createdAt: true, readAt: true } as const;

@Injectable()
export class SlaAlertService {
  private readonly logger = new Logger(SlaAlertService.name);
  private readonly mail = loadMailConfig();
  private running = false;
  private lastScanAt = 0;
  private readonly scanMs = Math.max(1000, Number(process.env.COMPLAINT_SLA_SCAN_MS) || 600_000);

  constructor(private readonly prisma: PrismaService) {}

  get pollMs() { return this.mail?.pollMs ?? 60_000; }

  // ── 사내 ──
  list(actor: ActorContext) {
    return this.prisma.complaintSlaAlert.findMany({ where: { companyCode: actor.companyCode }, select: { ...FIELDS, emailStatus: true, emailAttempts: true, emailSentAt: true, emailLastError: true }, orderBy: { createdAt: "desc" }, take: 200 });
  }
  async markRead(actor: ActorContext, id: string) {
    const row = await this.prisma.complaintSlaAlert.findFirst({ where: { id, companyCode: actor.companyCode }, select: FIELDS });
    if (!row) throw new NotFoundException("Alert not found");
    if (row.readAt) return row;
    await this.prisma.complaintSlaAlert.updateMany({ where: { id, readAt: null }, data: { readAt: new Date() } });
    return this.prisma.complaintSlaAlert.findFirstOrThrow({ where: { id }, select: FIELDS });
  }

  // 회사 단위 수동 스캔(운영 점검·시험용). 주기 스캔은 tick()이 전 회사를 돈다.
  scanCompany(actor: ActorContext) { return this.scan(new Date(), actor.companyCode); }

  async scan(now = new Date(), companyCode?: string): Promise<{ created: number }> {
    const rows = await this.prisma.complaint.findMany({
      where: { ...(companyCode ? { companyCode } : {}), status: { not: "CLOSED" }, parentComplaintId: null, receivedAt: { gte: new Date(now.getTime() - LOOKBACK_MS) } },
      select: { id: true, companyCode: true, complaintNo: true, customerCode: true, severity: true, receivedAt: true, stages: true, status: true, channel: true, disclosedAt: true }, take: 2000, orderBy: { receivedAt: "asc" },
    });
    if (!rows.length) return { created: 0 };
    const customers = await this.prisma.customer.findMany({ where: { code: { in: [...new Set(rows.map((r) => r.customerCode))] } }, select: { companyCode: true, code: true, sla: true } });
    const sla = new Map(customers.map((c) => [`${c.companyCode}\0${c.code}`, parseSla(c.sla)]));
    const data = rows.flatMap((r) => {
      const s = sla.get(`${r.companyCode}\0${r.customerCode}`);
      if (!s) return []; // 고객 마스터에 없으면 SLA가 없다
      const visible = r.channel === "PORTAL" || r.disclosedAt !== null;
      return slaMilestones({ receivedAt: r.receivedAt, severity: r.severity, stages: r.stages as Record<string, unknown>, closed: false }, s, now).map((m) => ({
        id: uuidv7(), companyCode: r.companyCode, complaintId: r.id, complaintNo: r.complaintNo, customerCode: r.customerCode, milestone: m.milestone, state: m.state, dueAt: m.dueAt,
        dedupeKey: `${r.id}:${m.milestone}:${m.state}`, emailStatus: visible ? "PENDING" : "SKIPPED",
      }));
    });
    if (!data.length) return { created: 0 };
    const done = await this.prisma.complaintSlaAlert.createMany({ data, skipDuplicates: true });
    return { created: done.count };
  }

  // ── 주기 실행: 스캔 + 고객 메일 ──
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      if (Date.now() - this.lastScanAt >= this.scanMs) { await this.scan(); this.lastScanAt = Date.now(); }
      await this.prisma.complaintSlaAlert.updateMany({ where: { emailStatus: "PENDING", createdAt: { lt: new Date(Date.now() - WINDOW_MS) } }, data: { emailStatus: "SKIPPED" } });
      if (this.mail) await this.deliver(this.mail);
    } catch (error) {
      this.logger.error(`Complaint SLA tick failed: ${sanitizeError(error)}`);
    } finally { this.running = false; }
  }

  private async deliver(mail: NonNullable<typeof this.mail>) {
    const due = await this.prisma.complaintSlaAlert.findMany({ where: { emailStatus: "PENDING", emailNextAt: { lte: new Date() } }, orderBy: { emailNextAt: "asc" }, take: 200, select: { id: true, companyCode: true, customerCode: true, emailAttempts: true, emailNextAt: true } });
    const groups = new Map<string, typeof due>();
    for (const row of due) { const key = `${row.companyCode}\0${row.customerCode}`; groups.set(key, [...(groups.get(key) ?? []), row]); }
    for (const rows of groups.values()) {
      const { companyCode, customerCode } = rows[0];
      const ids = rows.map((r) => r.id);
      const customer = await this.prisma.customer.findFirst({ where: { companyCode, code: customerCode }, select: { contactEmail: true, portalEnabled: true, active: true } });
      if (!customer?.contactEmail || !customer.portalEnabled || !customer.active) { await this.prisma.complaintSlaAlert.updateMany({ where: { id: { in: ids }, emailStatus: "PENDING" }, data: { emailStatus: "SKIPPED" } }); continue; }
      const claimed = await this.prisma.complaintSlaAlert.updateMany({ where: { id: { in: ids }, emailStatus: "PENDING", emailNextAt: { in: rows.map((r) => r.emailNextAt) } }, data: { emailNextAt: new Date(Date.now() + LEASE_MS) } });
      if (claimed.count !== ids.length) continue;
      try {
        await sendMail(mail, customer.contactEmail, `[AX-QMS] 확인할 알림이 ${ids.length}건 있습니다`, `포털에서 불만 처리 현황을 확인하세요.\n${mail.portalUrl}\n\n이 메일에는 상세 내용이 포함되어 있지 않습니다.`);
      } catch (error) {
        const attempts = Math.max(...rows.map((r) => r.emailAttempts)) + 1; const delay = nextDelayMs(attempts, mail.backoffMs);
        const detail = error instanceof Error && /^(SMTP|Invalid)/.test(error.message) ? error.message : ((error as NodeJS.ErrnoException)?.code ?? "SMTP error");
        const lastError = sanitizeError(detail, [mail.password, mail.user, customer.contactEmail]);
        this.logger.warn(`Customer SLA mail failed customer=${customerCode} attempts=${attempts}: ${lastError}`);
        await this.prisma.complaintSlaAlert.updateMany({ where: { id: { in: ids }, emailStatus: "PENDING" }, data: { emailAttempts: attempts, emailLastError: lastError, emailStatus: delay === null ? "FAILED" : "PENDING", emailNextAt: new Date(Date.now() + (delay ?? 0)) } });
        continue;
      }
      await this.prisma.complaintSlaAlert.updateMany({ where: { id: { in: ids }, emailStatus: "PENDING" }, data: { emailStatus: "SENT", emailSentAt: new Date(), emailAttempts: { increment: 1 }, emailLastError: null } })
        .catch((error: unknown) => this.logger.error(`Customer SLA mail sent but status update failed customer=${customerCode}: ${sanitizeError(error)}`));
    }
  }
}
