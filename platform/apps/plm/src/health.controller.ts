// Orchestrator와 운영 관측 도구가 사용하는 공개 Liveness·Readiness·Playbook 진도 Endpoint다.
import { Get, Patch, Put, Req, Res, Controller } from "@nestjs/common";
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

  private async ensureProgressTable() {
    await this.prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS plm.playbook_progress (
        actor_key TEXT PRIMARY KEY,
        cases_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
  }

  @Get("playbook-progress")
  @Public()
  async getPlaybookProgress() {
    await this.ensureProgressTable();
    const rows = await this.prisma.$queryRawUnsafe<Array<{ cases_json: Record<string, number[]> }>>(
      `SELECT cases_json FROM plm.playbook_progress WHERE actor_key = 'default'`,
    );
    return { progress: rows[0]?.cases_json ?? {} };
  }

  @Put("playbook-progress")
  @Patch("playbook-progress")
  @Public()
  async savePlaybookProgress(@Req() req: { body?: { cases?: Record<string, number[]> } }) {
    await this.ensureProgressTable();
    const rows = await this.prisma.$queryRawUnsafe<Array<{ cases_json: Record<string, number[]> }>>(
      `SELECT cases_json FROM plm.playbook_progress WHERE actor_key = 'default'`,
    );
    const merged = { ...(rows[0]?.cases_json ?? {}), ...(req.body?.cases ?? {}) };
    await this.prisma.$executeRawUnsafe(
      `INSERT INTO plm.playbook_progress (actor_key, cases_json, updated_at)
       VALUES ('default', $1::jsonb, NOW())
       ON CONFLICT (actor_key) DO UPDATE SET cases_json = EXCLUDED.cases_json, updated_at = NOW()`,
      JSON.stringify(merged),
    );
    return { progress: merged };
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
