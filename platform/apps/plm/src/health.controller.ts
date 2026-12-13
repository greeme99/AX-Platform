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
    return { status: "ok", service: "ax-plm", version: "0.1.0", timestamp: new Date().toISOString() };
  }

  @Get("live")
  @Public()
  liveness() {
    return { status: "alive", service: "ax-plm", uptimeSeconds: Math.floor(process.uptime()), timestamp: new Date().toISOString() };
  }

  @Get("ready")
  @Public()
  async readiness(@Res({ passthrough: true }) response: Response) {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      const outbox = await this.outbox.getStatus();
      return { status: "ready", service: "ax-plm", checks: { database: "up", outbox }, timestamp: new Date().toISOString() };
    } catch {
      response.status(503);
      return { status: "not_ready", service: "ax-plm", checks: { database: "down" }, timestamp: new Date().toISOString() };
    }
  }

  @Get("metrics")
  @Public()
  async metrics(@Res() response: Response) {
    const [outbox, products, openChanges] = await Promise.all([
      this.outbox.getStatus(),
      this.prisma.product.count(),
      this.prisma.engineeringChange.count({
        where: { status: { notIn: ["COMPLETED", "REJECTED", "CANCELLED", "CONVERTED"] } },
      }),
    ]);
    const lines = [
      "# HELP plm_outbox_pending Pending PLM outbox events awaiting publication",
      "# TYPE plm_outbox_pending gauge",
      `plm_outbox_pending ${outbox.pending}`,
      "# HELP plm_outbox_failed Failed PLM outbox events",
      "# TYPE plm_outbox_failed gauge",
      `plm_outbox_failed ${outbox.terminalFailures}`,
      "# HELP plm_outbox_archive_pending Pending PLM outbox events awaiting archive",
      "# TYPE plm_outbox_archive_pending gauge",
      `plm_outbox_archive_pending ${outbox.archivePending}`,
      "# HELP plm_products_total Total PLM products",
      "# TYPE plm_products_total gauge",
      `plm_products_total ${products}`,
      "# HELP plm_engineering_changes_open Open PLM ECR/ECO count",
      "# TYPE plm_engineering_changes_open gauge",
      `plm_engineering_changes_open ${openChanges}`,
    ];
    response.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    response.send(`${lines.join("\n")}\n`);
  }
}
