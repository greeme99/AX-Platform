// RFC 9457, 멱등성, 감사와 Event Outbox 공통 인프라를 제공한다.
import { createHash } from "node:crypto";
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";
import type { CallHandler, ExecutionContext, NestInterceptor } from "@nestjs/common";
import type { Request, Response } from "express";
import { catchError, from, mergeMap, Observable, of, throwError } from "rxjs";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { AuthenticatedRequest, ActorContext } from "../auth/qms-auth";
import { PrismaService } from "../prisma/prisma";

export class ProblemException extends Error {
  constructor(public readonly problem: { type: string; title: string; status: number; detail?: string }) { super(problem.detail ?? problem.title); }
}
export const problem = (status: number, title: string, detail?: string) => new ProblemException({ type: `https://ax.example/problems/qms-${status}`, title, status, detail });

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    if (error instanceof ProblemException) return res.status(error.problem.status).type("application/problem+json").json({ ...error.problem, instance: req.originalUrl });
    if (error instanceof HttpException) {
      const status = error.getStatus();
      const body = error.getResponse();
      const message = typeof body === "string" ? body : (body as { message?: string | string[] }).message;
      return res.status(status).type("application/problem+json").json({ type: `https://ax.example/problems/http-${status}`, title: HttpStatus[status], status, detail: Array.isArray(message) ? message.join(", ") : message, instance: req.originalUrl });
    }
    this.logger.error(`Unhandled exception ${req.method} ${req.originalUrl}`, error instanceof Error ? error.stack : undefined);
    return res.status(500).type("application/problem+json").json({ type: "https://ax.example/problems/internal-error", title: "Internal Server Error", status: 500, instance: req.originalUrl });
  }
}

export function parseVersion(raw?: string) {
  const version = Number(raw);
  if (!raw || !Number.isInteger(version) || version < 1 || version > 2_147_483_647) throw problem(400, "Invalid If-Match-Version", "If-Match-Version must be a positive integer");
  return version;
}

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}
  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest & Request>();
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method) || req.originalUrl.includes("/internal/events/")) return next.handle();
    const key = req.header("Idempotency-Key")?.trim();
    // 포털 multipart는 이 인터셉터가 multer보다 먼저 돌아 본문 해시에 파일이 빠진다. 업로드는 내용 해시로 이미 멱등이라 재생 대상에서 뺀다.
    if (req.portal && req.is("multipart/form-data") && key && key.length <= 128) return next.handle();
    if (!key || key.length > 128) throw problem(400, "Idempotency-Key required");
    // 포털 사용자는 협력사·고객 코드까지 범위에 넣어 다른 협력사의 같은 키 재생을 막는다.
    // O1 하드닝: 사내 사용자는 companyCode뿐 아니라 actor(sub)도 포함해 타 행위자 캐시 재사용을 막는다.
    const who = req.portal ? `${req.portal.companyCode}:portal:${req.portal.supplierCode ?? req.portal.customerCode}` : `${req.claims?.companyCode ?? "dual-mode"}:${req.claims?.sub ?? "dual-actor"}`;
    const scope = `${who}:${req.method}:${req.originalUrl}:${key}`;
    const requestHash = createHash("sha256").update(JSON.stringify({ body: req.body ?? null, version: req.header("If-Match-Version") ?? null })).digest("hex");
    const existing = await this.prisma.idempotencyRecord.findUnique({ where: { scope } });
    if (existing && existing.requestHash !== requestHash) throw problem(409, "Idempotency conflict");
    if (existing?.state === "COMPLETED") { context.switchToHttp().getResponse<Response>().status(existing.statusCode ?? 200); return of(existing.response); }
    if (existing) throw problem(409, "Request in progress");
    await this.prisma.idempotencyRecord.create({ data: { scope, requestHash, expiresAt: new Date(Date.now() + 900_000) } }).catch(() => { throw problem(409, "Request in progress"); });
    return next.handle().pipe(
      mergeMap(async (body: unknown) => {
        const statusCode = context.switchToHttp().getResponse<Response>().statusCode;
        await this.prisma.idempotencyRecord.update({ where: { scope }, data: { state: "COMPLETED", statusCode, response: JSON.parse(JSON.stringify(body ?? null)) as Prisma.InputJsonValue, expiresAt: new Date(Date.now() + 86_400_000) } });
        return body;
      }),
      catchError((error: unknown) => from(this.prisma.idempotencyRecord.deleteMany({ where: { scope, state: "PENDING" } })).pipe(mergeMap(() => throwError(() => error)))),
    );
  }
}

@Injectable()
export class PlatformService {
  private readonly logger = new Logger(PlatformService.name);
  constructor(private readonly prisma: PrismaService) {}
  async audit(actor: ActorContext, action: string, resource: string, resourceId: string, reason?: string, tx: Prisma.TransactionClient | PrismaService = this.prisma, change?: { before?: unknown; after?: unknown }) {
    const json = (value: unknown) => (value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue));
    // 모든 쓰기는 audit을 거치므로 여기서 표시명을 남긴다(DEC-QMS-WEB-031). 이름이 없는 토큰(dual 모드 등)은 건너뛴다.
    if (actor.name) await tx.actorDirectory.upsert({ where: { companyCode_actorId: { companyCode: actor.companyCode, actorId: actor.actorId } }, create: { companyCode: actor.companyCode, actorId: actor.actorId, displayName: actor.name.slice(0, 200) }, update: { displayName: actor.name.slice(0, 200) } });
    return tx.auditLog.create({ data: { id: uuidv7(), actorId: actor.actorId, roles: actor.roles, action, resource, resourceId, companyCode: actor.companyCode, reason, traceId: actor.traceId, before: json(change?.before), after: json(change?.after) } });
  }
  event(type: string, data: object, tx: Prisma.TransactionClient | PrismaService = this.prisma) {
    const id = uuidv7();
    return tx.outbox.create({ data: { id, type, source: "/domains/qms", time: new Date(), payload: { specversion: "1.0", id, source: "/domains/qms", type, time: new Date().toISOString(), datacontenttype: "application/json", data } } });
  }
  async outboxStatus() {
    const pending = await this.prisma.outbox.count({ where: { publishedAt: null } });
    if (pending) this.logger.warn(`${pending} outbox events are waiting for the approved broker adapter`);
    return { transport: "log", pending };
  }
}
