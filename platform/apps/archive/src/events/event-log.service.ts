// Event Archive 서비스 (ADR-024, 문서 26 §3·§4).
//
// 설계 요지.
//   - append-only. UPDATE·DELETE를 하지 않는다. 정정은 새 이벤트로 표현한다.
//   - 멱등은 event_id(PK)로. 같은 id 재전송은 삽입 충돌(P2002)로 흡수한다 — 별도 멱등 테이블 불필요.
//   - 타입 필터·스키마 검증을 하지 않는다. 미등록 타입도 그대로 보관한다(장애 시 원문 유실 방지).
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../node_modules/.prisma-archive/client';
import { PrismaService } from '../prisma/prisma.service';
import { ArchiveEventDto, type ArchiveResult } from './dto/archive-event.dto';
import { QueryEventsDto } from './dto/query-events.query';

@Injectable()
export class EventLogService {
  private readonly logger = new Logger(EventLogService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** 봉투 1건 또는 배열을 보관한다. 중복은 오류가 아니라 duplicated로 집계한다. */
  async archive(events: ArchiveEventDto[]): Promise<ArchiveResult> {
    let stored = 0;
    let duplicated = 0;
    for (const e of events) {
      try {
        await this.prisma.eventLog.create({
          data: {
            eventId: e.id,
            type: e.type,
            source: e.source,
            eventTime: new Date(e.time),
            subject: e.subject ?? null,
            payload: e as unknown as Prisma.InputJsonValue, // 봉투 전체를 원문 보관
            schemaVersion: e.specversion ?? null,
          },
        });
        stored += 1;
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          duplicated += 1; // 같은 event_id 재전송 — 멱등
          continue;
        }
        throw err;
      }
    }
    return { stored, duplicated, rejected: 0 };
  }

  async query(q: QueryEventsDto): Promise<{ events: unknown[]; page: number; size: number; total: number }> {
    const where: Prisma.EventLogWhereInput = {};
    if (q.type) {
      where.type = q.type.endsWith('*') ? { startsWith: q.type.slice(0, -1) } : q.type;
    }
    if (q.source) where.source = q.source;
    if (q.from || q.to) {
      where.eventTime = {
        ...(q.from ? { gte: new Date(q.from) } : {}),
        ...(q.to ? { lte: new Date(q.to) } : {}),
      };
    }
    const [events, total] = await Promise.all([
      this.prisma.eventLog.findMany({
        where,
        orderBy: { eventTime: 'desc' },
        skip: (q.page - 1) * q.size,
        take: q.size,
      }),
      this.prisma.eventLog.count({ where }),
    ]);
    return { events, page: q.page, size: q.size, total };
  }
}
