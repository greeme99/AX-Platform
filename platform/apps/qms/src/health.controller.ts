// 운영 도구가 사용하는 QMS Liveness와 Readiness를 제공한다.
import { Controller, Get, Res } from "@nestjs/common";
import type { Response } from "express";
import { Public } from "./auth/qms-auth";
import { ArchiveRelay } from "./common/archive-relay.service";
import { PlatformService } from "./common/platform";
import { PrismaService } from "./prisma/prisma";

@Controller("health")
export class HealthController {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly archive: ArchiveRelay) {}
  @Get() @Public() health() { return { status: "ok", service: "ax-qms", version: process.env.QMS_BUILD ?? "0.1.0", timestamp: new Date().toISOString() }; }
  @Get("live") @Public() live() { return { status: "alive", service: "ax-qms", uptimeSeconds: Math.floor(process.uptime()) }; }
  @Get("ready") @Public() async ready(@Res({ passthrough: true }) response: Response) { try { await this.prisma.$queryRaw`SELECT 1`; return { status: "ready", checks: { database: "up", outbox: await this.platform.outboxStatus(), archive: await this.archive.getStatus() } }; } catch { response.status(503); return { status: "not_ready", checks: { database: "down" } }; } }
}
