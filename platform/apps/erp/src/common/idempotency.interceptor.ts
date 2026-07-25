// 쓰기 요청의 Idempotency-Key 헤더로 응답을 재사용한다 (ADR-004). 과도기 인메모리 — P1 Redis/DB로 대체.
import { BadRequestException, CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { Observable, of, tap } from 'rxjs';

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly store = new Map<string, unknown>();
  private readonly writeMethods = new Set(['POST', 'PATCH', 'PUT']);

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request>();
    if (!this.writeMethods.has(req.method)) {
      return next.handle();
    }
    // 내부 Event 수신 엔드포인트는 Event id 기반 Inbox 멱등을 쓰므로 Idempotency-Key를 요구하지 않는다.
    if (req.url.includes('/internal/')) {
      return next.handle();
    }
    const key = req.header('Idempotency-Key');
    if (!key) {
      throw new BadRequestException('Idempotency-Key 헤더가 필요합니다');
    }
    if (this.store.has(key)) {
      return of(this.store.get(key));
    }
    return next.handle().pipe(tap((body) => this.store.set(key, body)));
  }
}
