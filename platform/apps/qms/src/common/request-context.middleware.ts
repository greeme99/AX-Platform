// O3 관측: 모든 HTTP 요청에 X-Request-Id를 부여하고 비밀값 없는 구조화 JSON 접근 로그를 남긴다.
import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

export function requestContextMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
  sink: (line: string) => void = (line) => process.stdout.write(line + "\n"),
) {
  const incoming = req.header("x-request-id")?.trim();
  const requestId = incoming && /^[A-Za-z0-9._-]{1,128}$/.test(incoming) ? incoming : randomUUID();
  res.setHeader("X-Request-Id", requestId);
  (req as Request & { requestId?: string }).requestId = requestId;
  const started = Date.now();

  res.on("finish", () => {
    const entry = {
      ts: new Date().toISOString(),
      level: res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info",
      service: "ax-qms",
      requestId,
      method: req.method,
      path: (req.originalUrl || req.url || "").split("?")[0],
      status: res.statusCode,
      durationMs: Date.now() - started,
    };
    sink(JSON.stringify(entry));
  });

  next();
}
