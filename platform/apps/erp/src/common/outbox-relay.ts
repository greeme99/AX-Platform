// Outbox 릴레이 — 미발행 Event를 발행하고 published_at을 마킹한다(ADR-005). 스케줄러/워커가 drain()을 주기 호출한다.
// 과도기 전송: 실브로커 대신 HTTP 포워딩을 지원한다. EVENT_RELAY_MAP(JSON: eventType→URL)이 있으면 해당 URL로 POST, 없으면 로그 발행.
// P1에 Redis Streams/NATS 등 실브로커로 교체. 소비자는 Idempotent Consumer 전제.
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class OutboxRelay {
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly targets: Record<string, string> = this.loadTargets();

  constructor(private readonly prisma: PrismaService) {}

  async drain(batchSize = 100): Promise<number> {
    const rows = await this.prisma.outbox.findMany({
      where: { publishedAt: null },
      orderBy: { createdAt: 'asc' },
      take: batchSize,
    });

    let published = 0;
    for (const row of rows) {
      try {
        const url = this.targets[row.type];
        if (url) {
          await this.forward(url, row.payload);
          this.logger.log(`relay→HTTP ${row.type} id=${row.id} → ${url}`);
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

  private loadTargets(): Record<string, string> {
    const raw = process.env.EVENT_RELAY_MAP;
    if (!raw) {
      return {};
    }
    try {
      return JSON.parse(raw) as Record<string, string>;
    } catch {
      this.logger.warn('EVENT_RELAY_MAP 파싱 실패 — 로그 발행으로 폴백');
      return {};
    }
  }

  private async forward(url: string, payload: unknown): Promise<void> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`relay HTTP ${res.status}`);
    }
  }
}
