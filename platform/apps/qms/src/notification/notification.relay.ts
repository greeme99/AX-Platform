// Outbox 이벤트·일일 요약을 알림 발송 기록으로 만들고 채널로 보낸다(P10, DEC-QMS-WEB-036). ArchiveRelay와 독립이며 outbox는 읽기만 한다.
// 스캔 기준: 발송 기록(key×channel)이 없는 최근 7일 이내 outbox 이벤트. 첫 기동 시 과거 이벤트 폭주를 7일 창으로 제한한다.
import { Injectable, Logger } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { PrismaService } from "../prisma/prisma";
import { loadDue } from "../reliability/reliability.service";
import { countTrainingIssues } from "../training/training.service";
import { enabledChannels, loadNotifyConfig, sendChannel } from "./notification.channels";
import { baseUrl, buildDigest, buildMessage, type Channel, digestKey, initialStatus, nextDelayMs, sanitizeError, subscriptionAllows } from "./notification.policy";

const WINDOW_MS = 7 * 86_400_000;
const LEASE_MS = 120_000; // 선점한 행이 죽은 프로세스에 묶이지 않도록 하는 시간 제한
const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

@Injectable()
export class NotificationRelay {
  private readonly logger = new Logger(NotificationRelay.name);
  private readonly config = loadNotifyConfig();
  private running = false;
  private lastWarningAt = 0;
  private readonly digestDone = new Set<string>();
  private readonly bootAt = new Date();

  constructor(private readonly prisma: PrismaService) {}

  get pollMs() { return this.config.pollMs; }

  async tick(): Promise<void> {
    if (this.running) return;
    const channels = enabledChannels(this.config);
    if (!channels.length) {
      if (Date.now() - this.lastWarningAt >= 60_000) { this.logger.warn("NOTIFY_* channels are not set. Notification delivery is disabled."); this.lastWarningAt = Date.now(); }
      return;
    }
    this.running = true;
    try {
      await this.scanOutbox(channels);
      await this.scanDigest(channels);
      await this.deliver(channels);
    } catch (error) {
      this.logger.error(`Notification tick failed: ${sanitizeError(error)}`);
    } finally { this.running = false; }
  }

  // 발송 기록이 없는 outbox 이벤트를 채널별로 PENDING 행으로 만든다. unique 충돌은 무시한다.
  // 채널 첫 기동(그 채널의 outbox 발송 기록이 하나도 없음)이면 이번 프로세스 기동 전 이벤트는 보내지 않고 SKIPPED로 남긴다(DEC-QMS-WEB-040).
  // 기록이 생긴 뒤의 재기동은 7일 창 안에서 놓친 이벤트를 따라잡는다.
  private async scanOutbox(channels: Channel[]) {
    const base = baseUrl(); const since = new Date(Date.now() - WINDOW_MS);
    for (const channel of channels) {
      const fresh = !(await this.prisma.notificationDelivery.findFirst({ where: { channel, key: { startsWith: "outbox:" } }, select: { id: true } }));
      const events = await this.prisma.$queryRaw<{ id: string; type: string; payload: { data?: Record<string, unknown> }; created_at: Date }[]>`
        SELECT o.id, o.type, o.payload, o.created_at FROM qms.outbox o
        WHERE o.type = ANY(${this.config.events}::text[]) AND o.created_at >= ${since}
          AND NOT EXISTS (SELECT 1 FROM qms.notification_deliveries d WHERE d.key = 'outbox:' || o.id::text AND d.channel = ${channel})
        ORDER BY o.created_at LIMIT 200`;
      const now = new Date();
      const data = events.flatMap((e) => {
        const msg = buildMessage(e.type, e.payload?.data, base);
        const company = e.payload?.data?.companyCode;
        return msg ? [{ id: uuidv7(), companyCode: typeof company === "string" ? company.slice(0, 32) : null, key: `outbox:${e.id}`, eventType: e.type, channel, status: initialStatus(fresh, e.created_at, this.bootAt), nextAttemptAt: now, recordRef: msg.recordRef, message: msg.text }] : [];
      });
      // DEC-QMS-WEB-056-1. 구독 모드인 회사는 활성 구독이 없는 이벤트×채널을 SKIPPED로 남긴다(다시 스캔되지 않도록 기록은 만든다).
      const companies = [...new Set(data.flatMap((d) => (d.companyCode ? [d.companyCode] : [])))];
      const subs = companies.length ? await this.prisma.notificationSubscription.findMany({ where: { companyCode: { in: companies } }, select: { companyCode: true, eventType: true, channel: true, enabled: true } }) : [];
      const gated = data.map((d) => (d.companyCode && !subscriptionAllows(subs.filter((x) => x.companyCode === d.companyCode), d.eventType, d.channel) ? { ...d, status: "SKIPPED" } : d));
      if (gated.length) await this.prisma.notificationDelivery.createMany({ data: gated, skipDuplicates: true });
    }
  }

  // NOTIFY_DIGEST_HOUR 이후 첫 폴링에서 회사별 하루 1건. 0건이면 생략. 기록이 있는 회사만 대상(회사 마스터 없음).
  private async scanDigest(channels: Channel[]) {
    const now = new Date();
    if (now.getHours() < this.config.digestHour) return;
    const date = localDate(now);
    for (const key of this.digestDone) if (!key.startsWith(`digest:${date}:`)) this.digestDone.delete(key);
    const companies = await this.prisma.notificationDelivery.findMany({ where: { companyCode: { not: null } }, distinct: ["companyCode"], select: { companyCode: true } });
    const today = new Date(date); const soon = new Date(now.getTime() + 7 * 86_400_000);
    for (const { companyCode } of companies) {
      const company = companyCode!; const key = digestKey(date, company);
      if (this.digestDone.has(key)) continue;
      // 풀 부담을 줄이려 순차 실행한다(집계 5건뿐).
      const actionOverdue = await this.prisma.qualityAction.count({ where: { companyCode: company, status: "OPEN", dueDate: { lt: today } } });
      const capaActionOverdue = await this.prisma.capaAction.count({ where: { capa: { companyCode: company }, status: { in: ["OPEN", "IN_PROGRESS"] }, dueDate: { lt: today } } });
      const calibrationSoon = await this.prisma.equipment.count({ where: { companyCode: company, equipmentCategory: "GAUGE", status: "ACTIVE", calibrationDueAt: { gte: now, lte: soon } } });
      const calibrationExpired = await this.prisma.equipment.count({ where: { companyCode: company, equipmentCategory: "GAUGE", status: "ACTIVE", calibrationDueAt: { lt: now } } });
      const reliabilityOverdue = (await loadDue(this.prisma, company, now)).filter((r) => r.dueState === "OVERDUE").length;
      const trainingIssues = await countTrainingIssues(this.prisma, company, now);
      const text = buildDigest({ actionOverdue, capaActionOverdue, calibrationSoon, calibrationExpired, reliabilityOverdue, trainingIssues }, baseUrl());
      const subs = await this.prisma.notificationSubscription.findMany({ where: { companyCode: company }, select: { eventType: true, channel: true, enabled: true } });
      const allowed = channels.filter((channel) => subscriptionAllows(subs, "digest.daily", channel));
      if (text && allowed.length) await this.prisma.notificationDelivery.createMany({ data: allowed.map((channel) => ({ id: uuidv7(), companyCode: company, key, eventType: "digest.daily", channel, nextAttemptAt: now, message: text })), skipDuplicates: true });
      this.digestDone.add(key);
    }
  }

  private async deliver(channels: Channel[]) {
    const due = await this.prisma.notificationDelivery.findMany({ where: { status: "PENDING", channel: { in: channels }, nextAttemptAt: { lte: new Date() } }, orderBy: { nextAttemptAt: "asc" }, take: 50 });
    const secrets = [this.config.slackUrl, this.config.telegramToken];
    for (const row of due) {
      // 같은 nextAttemptAt를 본 한 인스턴스만 선점한다(다중 인스턴스·재진입 대비).
      const claim = await this.prisma.notificationDelivery.updateMany({ where: { id: row.id, status: "PENDING", nextAttemptAt: row.nextAttemptAt }, data: { nextAttemptAt: new Date(Date.now() + LEASE_MS) } });
      if (claim.count !== 1) continue;
      try {
        await sendChannel(this.config, row.channel as Channel, row.message);
        await this.prisma.notificationDelivery.updateMany({ where: { id: row.id, status: "PENDING" }, data: { status: "SENT", sentAt: new Date(), attempts: { increment: 1 }, lastError: null } });
      } catch (error) {
        const attempts = row.attempts + 1; const delay = nextDelayMs(attempts, this.config.backoffBaseMs);
        const lastError = sanitizeError(error, secrets);
        this.logger.warn(`Notification delivery failed id=${row.id} channel=${row.channel} attempts=${attempts}: ${lastError}`);
        await this.prisma.notificationDelivery.updateMany({ where: { id: row.id, status: "PENDING" }, data: { attempts, lastError, status: delay === null ? "FAILED" : "PENDING", nextAttemptAt: new Date(Date.now() + (delay ?? 0)) } });
      }
    }
  }
}

