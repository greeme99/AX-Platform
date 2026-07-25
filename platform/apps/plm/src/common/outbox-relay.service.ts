// PLM Revision Released Event를 개발 HTTP로 전달하고 그 외 Event는 Broker 승인 전 pending으로 유지한다.
import { PLM_EVENT_TYPES } from "@ax/event-schema";
import { Injectable, Logger } from "@nestjs/common";
import type { Outbox } from "../../node_modules/.prisma-plm/client";
import { loadAppConfig } from "../config/app-config";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class OutboxRelay {
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly config = loadAppConfig();
  private running = false;
  private lastPendingCount = -1;
  private lastWarningAt = 0;

  constructor(private readonly prisma: PrismaService) {}

  async flushBatch(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      if (this.config.outboxTransport === "log") {
        const pending = await this.prisma.outbox.count({ where: { publishedAt: null } });
        if (pending > 0 && (pending !== this.lastPendingCount || Date.now() - this.lastWarningAt >= 60_000)) {
          this.logger.warn(`${pending} outbox events are waiting for the approved broker adapter`);
          this.lastWarningAt = Date.now();
        }
        this.lastPendingCount = pending;
        return 0;
      }

      const pending = await this.prisma.outbox.findMany({
        where: { publishedAt: null, type: PLM_EVENT_TYPES.REVISION_RELEASED },
        orderBy: { createdAt: "asc" },
        take: 100,
      });
      let delivered = 0;
      for (const event of pending) {
        if (await this.deliverRevisionReleased(event)) delivered += 1;
      }
      return delivered;
    } finally {
      this.running = false;
    }
  }

  private async deliverRevisionReleased(event: Outbox): Promise<boolean> {
    try {
      const response = await fetch(this.config.outboxHttpRevisionReleasedUrl!, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-AX-Relay": "plm-dev-http" },
        body: JSON.stringify(event.payload),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error(`MES consumer returned HTTP ${response.status}`);
      await this.prisma.outbox.updateMany({
        where: { id: event.id, publishedAt: null },
        data: { publishedAt: new Date() },
      });
      this.logger.log(`Delivered ${event.type} id=${event.id}`);
      return true;
    } catch (error) {
      await this.prisma.outbox.update({
        where: { id: event.id },
        data: { attempts: { increment: 1 } },
      });
      this.logger.error(`Delivery failed id=${event.id}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  async getStatus() {
    const [pending, oldest, attempts] = await Promise.all([
      this.prisma.outbox.count({ where: { publishedAt: null } }),
      this.prisma.outbox.findFirst({ where: { publishedAt: null }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
      this.prisma.outbox.aggregate({ where: { publishedAt: null }, _max: { attempts: true } }),
    ]);
    return {
      transport: this.config.outboxTransport,
      pending,
      oldestCreatedAt: oldest?.createdAt.toISOString(),
      maxAttempts: attempts._max.attempts ?? 0,
    };
  }
}
