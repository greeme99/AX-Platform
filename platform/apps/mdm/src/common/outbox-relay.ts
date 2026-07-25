// Outbox 릴레이 — 미발행 Event를 브로커로 발행하고 published_at을 마킹한다(ADR-005). 스케줄러/워커가 drain()을 주기 호출한다.
// 과도기 브로커는 로그 스텁 — P1에 Redis Streams/NATS 발행으로 교체(소비자는 Idempotent Consumer).
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class OutboxRelay {
  private readonly logger = new Logger(OutboxRelay.name);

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
        // TODO(P1): 실제 브로커 발행으로 교체. 현재는 로그 발행(at-least-once, 소비자 멱등 전제).
        this.logger.log(`relay ${row.type} id=${row.id}`);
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
}
