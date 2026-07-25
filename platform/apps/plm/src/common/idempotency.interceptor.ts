// 쓰기 요청 응답을 DB에 보존해 동일 Idempotency-Key 재시도를 안전하게 재생한다.
import { createHash } from "node:crypto";
import type { CallHandler, ExecutionContext, NestInterceptor } from "@nestjs/common";
import { Injectable } from "@nestjs/common";
import type { Request, Response } from "express";
import { catchError, from, mergeMap, Observable, of, throwError } from "rxjs";
import { Prisma } from "../../node_modules/.prisma-plm/client";
import type { AuthenticatedRequest } from "../auth/plm-auth.guard";
import { PrismaService } from "../prisma/prisma.service";
import { ProblemException } from "./problem-details";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest & Request>();
    if (!WRITE_METHODS.has(request.method)) return next.handle();
    if (request.originalUrl.includes("/internal/events/")) return next.handle();

    const key = request.header("Idempotency-Key")?.trim();
    if (!key) throw this.problem(400, "Idempotency-Key required", "Every write request must include Idempotency-Key");
    if (key.length > 128) throw this.problem(400, "Invalid Idempotency-Key", "Idempotency-Key exceeds 128 characters");

    const companyCode = request.claims?.companyCode ?? "dual-mode";
    const scope = `${companyCode}:${request.method}:${request.originalUrl}:${key}`;
    const requestHash = createHash("sha256").update(JSON.stringify({
      body: request.body ?? null,
      ifMatchVersion: request.header("If-Match-Version") ?? null,
    })).digest("hex");
    const existing = await this.claim(scope, requestHash);
    if (existing?.state === "COMPLETED") {
      context.switchToHttp().getResponse<Response>().status(existing.statusCode ?? 200);
      return of(existing.response);
    }
    if (existing) throw this.problem(409, "Request in progress", "The same idempotent request is already in progress");

    return next.handle().pipe(
      mergeMap(async (body: unknown) => {
        const response = context.switchToHttp().getResponse<Response>();
        const jsonBody = JSON.parse(JSON.stringify(body ?? null)) as Prisma.InputJsonValue;
        await this.prisma.idempotencyRecord.update({
          where: { scope },
          data: {
            state: "COMPLETED",
            statusCode: response.statusCode,
            response: jsonBody,
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          },
        });
        return body;
      }),
      catchError((error: unknown) =>
        from(this.prisma.idempotencyRecord.deleteMany({ where: { scope, state: "PENDING" } })).pipe(
          mergeMap(() => throwError(() => error)),
        ),
      ),
    );
  }

  private async claim(scope: string, requestHash: string) {
    const current = await this.prisma.idempotencyRecord.findUnique({ where: { scope } });
    if (current) {
      if (current.requestHash !== requestHash) {
        throw this.problem(409, "Idempotency conflict", "The key was already used with a different request body");
      }
      if (current.state === "PENDING" && current.expiresAt <= new Date()) {
        await this.prisma.idempotencyRecord.deleteMany({ where: { scope, state: "PENDING", expiresAt: { lte: new Date() } } });
      } else {
        return current;
      }
    }

    try {
      await this.prisma.idempotencyRecord.create({
        data: { scope, requestHash, state: "PENDING", expiresAt: new Date(Date.now() + 15 * 60 * 1000) },
      });
      return null;
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
      const winner = await this.prisma.idempotencyRecord.findUniqueOrThrow({ where: { scope } });
      if (winner.requestHash !== requestHash) {
        throw this.problem(409, "Idempotency conflict", "The key was already used with a different request body");
      }
      return winner;
    }
  }

  private problem(status: number, title: string, detail: string): ProblemException {
    return new ProblemException({ type: `https://ax.example/problems/idempotency-${status}`, title, status, detail });
  }
}
