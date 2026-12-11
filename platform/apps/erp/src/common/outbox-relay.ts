// Outbox 릴레이 — 미발행 Event를 발행하고 published_at을 마킹한다(ADR-005). 스케줄러/워커가 drain()을 주기 호출한다.
// 과도기 전송: 실브로커 대신 HTTP 포워딩을 지원한다. EVENT_RELAY_MAP(JSON: eventType→URL)이 있으면 해당 URL로 POST, 없으면 로그 발행.
// P1에 Redis Streams/NATS 등 실브로커로 교체. 소비자는 Idempotent Consumer 전제.
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ArchiveRelay } from './archive-relay';

@Injectable()
export class OutboxRelay {
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly targets: Record<string, string[]> = this.loadTargets();
  private readonly archiveRelay = new ArchiveRelay('erp');

  constructor(private readonly prisma: PrismaService) {}

  async drain(batchSize = 100): Promise<number> {
    const published = await this.publishBatch(batchSize);
    // 아카이브는 업무 전달과 독립이다(P-B9). 전달 결과와 무관하게 항상 수행하고,
    // 실패해도 published 집계나 업무 상태에 영향을 주지 않는다.
    await this.archiveBatch(batchSize);
    return published;
  }

  private async publishBatch(batchSize: number): Promise<number> {
    const rows = await this.prisma.outbox.findMany({
      where: { publishedAt: null },
      orderBy: { createdAt: 'asc' },
      take: batchSize,
    });

    let published = 0;
    for (const row of rows) {
      try {
        const urls = this.targets[row.type] ?? [];
        if (urls.length > 0) {
          for (const url of urls) {
            await this.forward(url, row.payload);
            this.logger.log(`relay→HTTP ${row.type} id=${row.id} → ${url}`);
          }
        } else {
          this.logger.log(`relay(log) ${row.type} id=${row.id}`);
        }
        await this.prisma.outbox.update({ where: { id: row.id }, data: { publishedAt: new Date() } });
        published += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`relay 실패 id=${row.id}: ${msg}`);
        await this.prisma.outbox.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
      }
    }
    return published;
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

  private loadTargets(): Record<string, string[]> {
    const raw = process.env.EVENT_RELAY_MAP;
    if (!raw) {
      return {};
    }
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const result: Record<string, string[]> = {};
      for (const [eventType, value] of Object.entries(parsed)) {
        if (typeof value === 'string' && value.trim()) {
          result[eventType] = [value.trim()];
        } else if (Array.isArray(value)) {
          const urls = value
            .map((v) => (typeof v === 'string' ? v.trim() : typeof v === 'object' && v && typeof (v as { url?: unknown }).url === 'string' ? ((v as { url: string }).url).trim() : ''))
            .filter(Boolean);
          if (urls.length > 0) result[eventType] = urls;
        }
      }
      return result;
    } catch {
      this.logger.warn('EVENT_RELAY_MAP 파싱 실패 — 로그 발행으로 폴백');
      return {};
    }
  }

  private async forward(url: string, payload: unknown): Promise<void> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    const secret = process.env.INTERNAL_EVENT_SECRET?.trim();
    if (secret) {
      headers['x-internal-event-secret'] = secret;
    }
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`relay HTTP ${res.status}`);
    }
  }
}
