// NestJS 예외를 RFC 9457 application/problem+json으로 정규화한다.
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from "@nestjs/common";
import type { Request, Response } from "express";
import { ProblemException, type ProblemDetails } from "./problem-details";

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const traceHeader = request.headers["x-trace-id"];
    const traceId = Array.isArray(traceHeader) ? traceHeader[0] : traceHeader;

    let problem: ProblemDetails;
    if (error instanceof ProblemException) {
      problem = { ...error.problem, instance: request.originalUrl, traceId };
    } else if (error instanceof HttpException) {
      const status = error.getStatus();
      const body = error.getResponse();
      const detail = typeof body === "string" ? body : this.messageFrom(body);
      problem = {
        type: `https://ax.example/problems/http-${status}`,
        title: HttpStatus[status] ?? "HTTP Error",
        status,
        detail,
        instance: request.originalUrl,
        traceId,
      };
    } else {
      problem = {
        type: "https://ax.example/problems/internal-error",
        title: "Internal Server Error",
        status: 500,
        detail: "An unexpected error occurred",
        instance: request.originalUrl,
        traceId,
      };
    }

    response.status(problem.status).type("application/problem+json").json(problem);
  }

  private messageFrom(body: object): string | undefined {
    if (!("message" in body)) return undefined;
    const message = (body as { message?: string | string[] }).message;
    return Array.isArray(message) ? message.join(", ") : message;
  }
}
