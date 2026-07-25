// 모든 예외를 RFC 9457 application/problem+json으로 직렬화한다 (ADR-004).
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let body: Record<string, unknown> = { type: 'about:blank', title: 'Internal Server Error' };

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const r = exception.getResponse();
      if (typeof r === 'object' && r !== null) {
        body = { type: 'about:blank', title: HttpStatus[status] ?? 'Error', ...(r as Record<string, unknown>) };
      } else {
        body = { type: 'about:blank', title: String(r) };
      }
    }

    body.status = status;
    body.instance = req.url;
    res.status(status).type('application/problem+json').json(body);
  }
}
