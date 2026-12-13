// QMS Outbox HTTP 릴레이 — EVENT_RELAY_MAP(단일 URL 또는 멀티 타깃 배열) 기반으로 미발행 이벤트를 전달한다(ADR-005 · ADR-025).
import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma";

@Injectable()
export class OutboxRelay {
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly targets: Record<string, string[]> = this.loadTargets();
  private running = false;

  constructor(private readonly prisma: PrismaService) {}

  async flushBatch(batchSize = 100): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const rows = await this.prisma.outbox.findMany({
        where: { publishedAt: null },
        orderBy: { createdAt: "asc" },
        take: batchSize,
      });
      let published = 0;
      for (const row of rows) {
        try {
          const urls = this.targets[row.type] ?? [];
          for (const url of urls) {
            await this.forward(url, row.payload);
            this.logger.log(`relay→HTTP ${row.type} id=${row.id} → ${url}`);
          }
          await this.prisma.outbox.update({
            where: { id: row.id },
            data: { publishedAt: new Date() },
          });
          published += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(`relay 실패 id=${row.id} type=${row.type}: ${msg}`);
          await this.prisma.outbox.update({
            where: { id: row.id },
            data: { attempts: { increment: 1 } },
          });
        }
      }
      return published;
    } finally {
      this.running = false;
    }
  }

  private loadTargets(): Record<string, string[]> {
    const raw = process.env.EVENT_RELAY_MAP;
    if (!raw?.trim()) return {};
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const result: Record<string, string[]> = {};
      for (const [eventType, value] of Object.entries(parsed)) {
        if (typeof value === "string" && value.trim()) {
          result[eventType] = [value.trim()];
        } else if (Array.isArray(value)) {
          const urls = value
            .map((v) =>
              typeof v === "string"
                ? v.trim()
                : typeof v === "object" && v && typeof (v as { url?: unknown }).url === "string"
                  ? ((v as { url: string }).url).trim()
                  : "",
            )
            .filter(Boolean);
          if (urls.length > 0) result[eventType] = urls;
        }
      }
      return result;
    } catch {
      this.logger.warn("EVENT_RELAY_MAP 파싱 실패 — 로그 발행으로 폴백");
      return {};
    }
  }

  private async forward(url: string, payload: unknown): Promise<void> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    const secret = process.env.INTERNAL_EVENT_SECRET?.trim();
    if (secret) {
      headers["x-internal-event-secret"] = secret;
    }
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      throw new Error(`relay HTTP ${res.status}`);
    }
  }
}
