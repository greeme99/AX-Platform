// Event Archive 엔드포인트 (ADR-024, 문서 26 §4).
//   POST /api/v1/internal/events/archive  — 수집. 모든 도메인이 발행자이므로 인증만 요구한다.
//   GET  /api/v1/events                    — 조회. platform:auditor/admin 제한.
import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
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
  //
  // ⚠ 검증을 여기서 직접 한다. 파라미터 타입이 유니온(DTO | DTO[])이면 Nest가 metatype을 못 정해
  //   전역 ValidationPipe가 **통째로 건너뛴다** → 봉투 필수 필드가 없어도 서비스까지 내려가 500이 났다.
  //   미등록 "타입"은 받아야 하지만(A-5), 봉투로서 깨진 요청은 400으로 거절해야 한다.
  archive(@Body() body: unknown): Promise<ArchiveResult> {
    const raw: unknown[] = Array.isArray(body) ? body : [body];
    // 배치 크기는 검증 전에 본다 — 대량 요청을 파싱·검증하느라 자원을 쓰지 않는다.
    if (raw.length === 0) {
      throw new ProblemException({
        type: 'https://ax.example/problems/invalid-request',
        title: 'Empty batch',
        status: 400,
        detail: '최소 1건의 CloudEvent가 필요합니다',
      });
    }
    if (raw.length > MAX_BATCH) {
      throw new ProblemException({
        type: 'https://ax.example/problems/invalid-request',
        title: 'Batch too large',
        status: 400,
        detail: `배열은 최대 ${MAX_BATCH}건입니다`,
      });
    }
    return this.service.archive(this.validateEnvelopes(raw));
  }

  /** 봉투 최소 필수 필드만 검증한다. 타입 화이트리스트는 두지 않는다(A-5). */
  private validateEnvelopes(raw: unknown[]): ArchiveEventDto[] {
    const instances = plainToInstance(ArchiveEventDto, raw, { enableImplicitConversion: false });
    const problems: string[] = [];
    instances.forEach((instance, i) => {
      const errors = validateSync(instance as object, {
        whitelist: true,
        forbidNonWhitelisted: false,
      });
      if (errors.length > 0) {
        const fields = errors.map((e) => e.property).join(', ');
        problems.push(`[${i}] ${fields}`);
      }
    });
    if (problems.length > 0) {
      throw new ProblemException({
        type: 'https://ax.example/problems/invalid-request',
        title: 'Invalid CloudEvent envelope',
        status: 400,
        detail: `봉투 필수 필드가 없거나 형식이 잘못됐습니다 — ${problems.join(' / ')}`,
      });
    }
    return instances;
  }

  @Get('events')
  @RequireRoles('platform:auditor', 'platform:admin')
  query(@Query() q: QueryEventsDto): Promise<{ events: unknown[]; page: number; size: number; total: number }> {
    return this.service.query(q);
  }
}
