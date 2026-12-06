// Outbox 릴레이 — 미발행 Event를 멀티 타깃 HTTP Fan-Out으로 전파하고 소비자별 배달 상태를 추적한다(ADR-005·025).
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ArchiveRelay } from './archive-relay';
import { parseRelayMap, type RelayMap, type RelayTarget } from './relay-map';
import { RedisStreamPublisher } from './redis-stream-publisher';

const DEFAULT_HTTP_TIMEOUT_MS = 5000;

@Injectable()
export class OutboxRelay {
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly relayMap: RelayMap = this.loadRelayMap();
  private readonly archiveRelay = new ArchiveRelay('mdm');
  private readonly redisPublisher = new RedisStreamPublisher();
  private readonly internalSecret = process.env.INTERNAL_EVENT_SECRET?.trim() || '';
  private readonly httpTimeoutMs = this.loadTimeoutMs();
  private draining = false;

  constructor(private readonly prisma: PrismaService) {}

  async drain(batchSize = 100): Promise<number> {
    if (this.draining) {
      return 0;
    }
    this.draining = true;
    try {
      const published = await this.publishBatch(batchSize);
      // 아카이브는 업무 전달과 독립이다(P-B9). 전달 결과와 무관하게 항상 수행한다.
      await this.archiveBatch(batchSize);
      return published;
    } finally {
      this.draining = false;
    }
  }

  private async publishBatch(batchSize: number): Promise<number> {
    const rows = await this.prisma.outbox.findMany({
      where: { publishedAt: null },
      orderBy: { createdAt: 'asc' },
      take: batchSize,
      include: { deliveries: true },
    });

    let published = 0;
    for (const row of rows) {
      const targets = this.relayMap[row.type] ?? [];
      if (targets.length === 0) {
        this.logger.log(`relay(log) ${row.type} id=${row.id}`);
        await this.prisma.outbox.update({
          where: { id: row.id },
          data: { publishedAt: new Date() },
        });
        published += 1;
        continue;
      }

      const deliveredAll = await this.fanOut(row.id, row.type, row.payload, targets, row.deliveries);
      if (this.redisPublisher.enabled && deliveredAll) {
        try {
          const streamId = await this.redisPublisher.publish(row.id, row.type, row.payload);
          this.logger.log(`relay→Redis ${row.type} id=${row.id} streamId=${streamId}`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(`Redis Stream 발행 경고 id=${row.id}: ${msg}`);
        }
      }
      if (deliveredAll) {
        await this.prisma.outbox.update({
          where: { id: row.id },
          data: { publishedAt: new Date() },
        });
        published += 1;
      } else {
        await this.prisma.outbox.update({
          where: { id: row.id },
          data: { attempts: { increment: 1 } },
        });
      }
    }
    return published;
  }

  private async fanOut(
    outboxId: string,
    eventType: string,
    payload: unknown,
    targets: RelayTarget[],
    existing: Array<{ targetName: string; status: string }>,
  ): Promise<boolean> {
    const statusByTarget = new Map(existing.map((d) => [d.targetName, d.status]));
    let allDelivered = true;

    for (const t of targets) {
      if (statusByTarget.get(t.target) === 'DELIVERED') {
        continue;
      }

      try {
        await this.forward(t.url, payload);
        await this.prisma.outboxDelivery.upsert({
          where: { outboxId_targetName: { outboxId, targetName: t.target } },
          create: {
            outboxId,
            targetName: t.target,
            targetUrl: t.url,
            status: 'DELIVERED',
            attempts: 1,
            deliveredAt: new Date(),
          },
          update: {
            targetUrl: t.url,
            status: 'DELIVERED',
            attempts: { increment: 1 },
            lastError: null,
            deliveredAt: new Date(),
          },
        });
        this.logger.log(`relay→HTTP ${eventType} id=${outboxId} target=${t.target}`);
      } catch (err) {
        allDelivered = false;
        const msg = (err instanceof Error ? err.message : String(err)).slice(0, 500);
        this.logger.warn(`relay 실패 ${eventType} id=${outboxId} target=${t.target}: ${msg}`);
        await this.prisma.outboxDelivery.upsert({
          where: { outboxId_targetName: { outboxId, targetName: t.target } },
          create: {
            outboxId,
            targetName: t.target,
            targetUrl: t.url,
            status: 'FAILED',
            attempts: 1,
            lastError: msg,
          },
          update: {
            targetUrl: t.url,
            status: 'FAILED',
            attempts: { increment: 1 },
            lastError: msg,
          },
        });
      }
    }

    return allDelivered;
  }

  /** 미보관 이벤트를 Event Archive로 보낸다. publishedAt 조건이 없다 — 전달 여부와 무관하게 원문을 남긴다. */
  private async archiveBatch(batchSize: number): Promise<void> {
    if (!this.archiveRelay.enabled) return;
    const rows = await this.prisma.outbox.findMany({
      where: { archivedAt: null },
      orderBy: { createdAt: 'asc' },
      take: batchSize,
    });
    for (const row of rows) {
      const ok = await this.archiveRelay.archive({ id: row.id, payload: row.payload });
      if (ok) {
        await this.prisma.outbox.updateMany({
          where: { id: row.id, archivedAt: null },
          data: { archivedAt: new Date() },
        });
      }
    }
  }

  private loadRelayMap(): RelayMap {
    const raw = process.env.MDM_RELAY_MAP ?? process.env.EVENT_RELAY_MAP;
    const map = parseRelayMap(raw);
    if (raw && Object.keys(map).length === 0) {
      this.logger.warn('MDM_RELAY_MAP 파싱 실패 또는 빈 맵 — 로그 발행으로 폴백');
    }
    return map;
  }

  private loadTimeoutMs(): number {
    const parsed = Number(process.env.OUTBOX_HTTP_TIMEOUT_MS);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_HTTP_TIMEOUT_MS;
  }

  private async forward(url: string, payload: unknown): Promise<void> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.internalSecret) {
      headers['x-internal-event-secret'] = this.internalSecret;
    }
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.httpTimeoutMs),
    });
    if (!res.ok) {
      throw new Error(`relay HTTP ${res.status}`);
    }
  }
}
