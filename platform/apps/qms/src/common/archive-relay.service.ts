// QMS Event Archive 전달을 승인 전 Broker log 경계와 독립적으로 재시도한다.
import { Injectable, Logger } from "@nestjs/common";
import { loadAppConfig } from "../config/app-config";
import { PrismaService } from "../prisma/prisma";

@Injectable()
export class ArchiveRelay {
  private readonly logger = new Logger(ArchiveRelay.name);
  private readonly config = loadAppConfig();
  private running = false;
  private lastWarningAt = 0;

  constructor(private readonly prisma: PrismaService) {}

  async flushBatch(): Promise<number> {
    if (this.running) return 0;
    if (!this.config.archiveUrl) {
      if (Date.now() - this.lastWarningAt >= 60_000) {
        this.logger.warn("ARCHIVE_URL is not set. Event Archive delivery is disabled.");
        this.lastWarningAt = Date.now();
      }
      return 0;
    }
    this.running = true;
    try {
      const pending = await this.prisma.outbox.findMany({ where: { archivedAt: null }, orderBy: { createdAt: "asc" }, take: 100 });
      let archived = 0;
      for (const event of pending) {
        try {
          const response = await fetch(this.config.archiveUrl, { method: "POST", headers: { "Content-Type": "application/json", "X-AX-Relay": "qms-event-archive" }, body: JSON.stringify(event.payload), signal: AbortSignal.timeout(5000) });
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
      this.running = false;
    }
  }

  async getStatus() {
    const [pending, oldest] = await Promise.all([
      this.prisma.outbox.count({ where: { archivedAt: null } }),
      this.prisma.outbox.findFirst({ where: { archivedAt: null }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    ]);
    return { enabled: Boolean(this.config.archiveUrl), pending, oldestCreatedAt: oldest?.createdAt.toISOString() };
  }
}
