// 쓰기 요청의 Idempotency-Key 헤더로 응답을 재사용한다 (ADR-004).
//
// v2 (2026-07-25, 문서 23 §2.2) — 인메모리 Map에서 DB(mdm.idempotency_record)로 승격했다.
// 근거. PLM 위임 경로(ADR-023)는 릴레이 재시도가 전제라 프로세스 재기동으로 멱등이 소실되면 안 된다.
// 규칙.
//   같은 key + 같은 request_hash -> 저장된 응답을 그대로 재생한다.
//   같은 key + 다른 request_hash -> 409. 키 재사용은 오류다.
import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { Observable, from, of, switchMap, tap } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import { ProblemException } from './problem';

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(IdempotencyInterceptor.name);
  private readonly writeMethods = new Set(['POST', 'PATCH', 'PUT']);

  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request>();
    if (!this.writeMethods.has(req.method)) {
      return next.handle();
    }
    const key = req.header('Idempotency-Key');
    if (!key) {
      throw new BadRequestException('Idempotency-Key 헤더가 필요합니다');
    }
    const endpoint = `${req.method} ${req.path}`;
    const hash = createHash('sha256').update(JSON.stringify(req.body ?? {})).digest('hex');

    return from(this.prisma.idempotencyRecord.findUnique({ where: { key } })).pipe(
      switchMap((found) => {
        if (found) {
          if (found.requestHash !== hash || found.endpoint !== endpoint) {
            throw new ProblemException({
              type: 'https://ax.example/problems/idempotency-conflict',
              title: 'Idempotency key reuse',
              status: 409,
              detail: '같은 Idempotency-Key로 다른 요청이 들어왔습니다',
            });
          }
          return of(found.response);
        }
        return next.handle().pipe(
          tap((body) => {
            // 저장 실패가 업무 응답을 막지 않게 한다. 최악의 경우 재시도가 한 번 더 실행될 뿐이다.
            const res = context.switchToHttp().getResponse<{ statusCode?: number }>();
            void this.prisma.idempotencyRecord
              .create({
                data: {
                  key,
                  endpoint,
                  requestHash: hash,
                  statusCode: res.statusCode ?? 200,
                  response: (body ?? null) as never,
                },
              })
              .catch((err: unknown) => this.logger.warn(`멱등 레코드 저장 실패 key=${key}: ${String(err)}`));
          }),
        );
      }),
    );
  }
}
