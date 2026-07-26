// AX-CRM Liveness·Readiness와 Shadow Outbox 상태를 제공한다.
import { Controller, Get } from "@nestjs/common";
import { Public } from "./auth/crm-auth";
import { ArchiveRelay } from "./common/archive-relay.service";
import { PlatformService } from "./common/platform";
import { PrismaService } from "./prisma/prisma";

@Controller("health")
export class HealthController {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly archive: ArchiveRelay) {}
  @Get() @Public() live() { return { status: "ok", service: "crm" }; }
  @Get("ready") @Public() async ready() { await this.prisma.$queryRaw`SELECT 1`; return { status: "ready", outbox: await this.platform.outboxStatus(), archive: await this.archive.getStatus() }; }
}
