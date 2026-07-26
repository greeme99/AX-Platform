// 승인 브로커 전 dev HTTP 전달과 at-least-once 재시도를 제공하는 WMS Outbox Relay다.
import { WMS_EVENT_TYPES } from "@ax/event-schema";
import { Injectable, Logger } from "@nestjs/common";
import type { Outbox } from "../../node_modules/.prisma-wms/client";
import { loadAppConfig } from "../config/app-config";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class OutboxRelay {
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly config = loadAppConfig();
  private running = false;
  private archiveRunning = false;
  private lastPendingCount = -1;
  private lastWarningAt = 0;
  private lastArchiveWarningAt = 0;

  constructor(private readonly prisma: PrismaService) {}

  async flushBatch(): Promise<number> {
    void this.flushArchiveBatch();
    if (this.running) return 0;
    this.running = true;
    try {
      const pending = await this.prisma.outbox.findMany({
        where: { publishedAt: null },
        orderBy: { createdAt: "asc" },
        take: 100,
      });
      if (this.config.outboxTransport === "log") {
        if (pending.length > 0 && (pending.length !== this.lastPendingCount || Date.now() - this.lastWarningAt >= 60_000)) {
          this.logger.warn(`${pending.length} outbox events are waiting for the approved broker adapter`);
          this.lastWarningAt = Date.now();
        }
        this.lastPendingCount = pending.length;
        return 0;
      }
      let delivered = 0;
      for (const event of pending) {
        if (event.type !== WMS_EVENT_TYPES.GOODS_ISSUE_RECORDED) continue;
        if (await this.deliverGoodsIssue(event)) delivered += 1;
      }
      return delivered;
    } finally {
      this.running = false;
    }
  }

  async getStatus() {
    const [pending, oldest, attempts, archivePending, archiveOldest] = await Promise.all([
      this.prisma.outbox.count({ where: { publishedAt: null } }),
      this.prisma.outbox.findFirst({ where: { publishedAt: null }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
      this.prisma.outbox.aggregate({ where: { publishedAt: null }, _max: { attempts: true } }),
      this.prisma.outbox.count({ where: { archivedAt: null } }),
      this.prisma.outbox.findFirst({ where: { archivedAt: null }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    ]);
    return {
      transport: this.config.outboxTransport,
      pending,
      oldestCreatedAt: oldest?.createdAt.toISOString(),
      maxAttempts: attempts._max.attempts ?? 0,
      archivePending,
      archiveOldestCreatedAt: archiveOldest?.createdAt.toISOString(),
    };
  }

  async flushArchiveBatch(): Promise<number> {
    if (this.archiveRunning) return 0;
    if (!this.config.archiveUrl) {
      if (Date.now() - this.lastArchiveWarningAt >= 60_000) {
        this.logger.warn("ARCHIVE_URL is not set. Event Archive delivery is disabled.");
        this.lastArchiveWarningAt = Date.now();
      }
      return 0;
    }
    this.archiveRunning = true;
    try {
      const pending = await this.prisma.outbox.findMany({
        where: { archivedAt: null }, orderBy: { createdAt: "asc" }, take: 100,
      });
      let archived = 0;
      for (const event of pending) {
        try {
          const response = await fetch(this.config.archiveUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-AX-Relay": "wms-event-archive" },
            body: JSON.stringify(event.payload),
            signal: AbortSignal.timeout(5000),
          });
          if (!response.ok) throw new Error(`Archive returned HTTP ${response.status}`);
          await this.prisma.outbox.updateMany({ where: { id: event.id, archivedAt: null }, data: { archivedAt: new Date() } });
          archived += 1;
        } catch (error) {
          this.logger.error(`Archive delivery failed id=${event.id}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return archived;
    } catch (error) {
      this.logger.error(`Archive batch failed: ${error instanceof Error ? error.message : String(error)}`);
      return 0;
    } finally {
      this.archiveRunning = false;
    }
  }

  private async deliverGoodsIssue(event: Outbox): Promise<boolean> {
    try {
      const response = await fetch(this.config.outboxHttpGoodsIssueUrl!, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-AX-Relay": "wms-dev-http" },
        body: JSON.stringify(event.payload),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error(`ERP consumer returned HTTP ${response.status}`);
      await this.prisma.outbox.updateMany({ where: { id: event.id, publishedAt: null }, data: { publishedAt: new Date() } });
      this.logger.log(`Delivered ${event.type} id=${event.id}`);
      return true;
    } catch (error) {
      await this.prisma.outbox.update({ where: { id: event.id }, data: { attempts: { increment: 1 } } });
      this.logger.error(`Delivery failed id=${event.id}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }
}
