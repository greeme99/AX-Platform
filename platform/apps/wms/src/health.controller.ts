// Orchestrator와 운영 관측 도구가 사용하는 공개 Liveness·Readiness Endpoint다.
import { Controller, Get, Res } from "@nestjs/common";
import type { Response } from "express";
import { Public } from "./auth/public.decorator";
import { OutboxRelay } from "./common/outbox-relay.service";
import { PrismaService } from "./prisma/prisma.service";

@Controller("health")
export class HealthController {
  constructor(private readonly prisma: PrismaService, private readonly outbox: OutboxRelay) {}

  @Get()
  @Public()
  health() {
    return {
      status: "ok",
      service: "ax-wms",
      version: "0.1.0",
      timestamp: new Date().toISOString(),
    };
  }

  @Get("live")
  @Public()
  liveness() {
    return { status: "alive", service: "ax-wms", uptimeSeconds: Math.floor(process.uptime()), timestamp: new Date().toISOString() };
  }

  @Get("ready")
  @Public()
  async readiness(@Res({ passthrough: true }) response: Response) {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      const outbox = await this.outbox.getStatus();
      return { status: "ready", service: "ax-wms", checks: { database: "up", outbox }, timestamp: new Date().toISOString() };
    } catch {
      response.status(503);
      return { status: "not_ready", service: "ax-wms", checks: { database: "down" }, timestamp: new Date().toISOString() };
    }
  }
}
