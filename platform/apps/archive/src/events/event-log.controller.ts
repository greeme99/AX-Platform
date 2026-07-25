// Event Archive 엔드포인트 (ADR-024, 문서 26 §4).
//   POST /api/v1/internal/events/archive  — 수집. 모든 도메인이 발행자이므로 인증만 요구한다.
//   GET  /api/v1/events                    — 조회. platform:auditor/admin 제한.
import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { RequireRoles } from '../auth/require-roles.decorator';
import { ProblemException } from '../common/problem';
import { ArchiveEventDto, type ArchiveResult } from './dto/archive-event.dto';
import { QueryEventsDto } from './dto/query-events.query';
import { EventLogService } from './event-log.service';

const MAX_BATCH = 100;

@Controller()
export class EventLogController {
  constructor(private readonly service: EventLogService) {}

  @Post('internal/events/archive')
  @HttpCode(200)
  // 인가는 인증만. @RequireRoles 미선언 → 인증된 도메인 서비스 토큰이면 통과 (26 §4.3).
  archive(@Body() body: ArchiveEventDto | ArchiveEventDto[]): Promise<ArchiveResult> {
    const events = Array.isArray(body) ? body : [body];
    if (events.length === 0) {
      throw new ProblemException({
        type: 'https://ax.example/problems/invalid-request',
        title: 'Empty batch',
        status: 400,
        detail: '최소 1건의 CloudEvent가 필요합니다',
      });
    }
    if (events.length > MAX_BATCH) {
      throw new ProblemException({
        type: 'https://ax.example/problems/invalid-request',
        title: 'Batch too large',
        status: 400,
        detail: `배열은 최대 ${MAX_BATCH}건입니다`,
      });
    }
    return this.service.archive(events);
  }

  @Get('events')
  @RequireRoles('platform:auditor', 'platform:admin')
  query(@Query() q: QueryEventsDto): Promise<{ events: unknown[]; page: number; size: number; total: number }> {
    return this.service.query(q);
  }
}
