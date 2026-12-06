// PLM Outbox를 업무 대상과 비소비 Event Archive로 독립 전달한다.
import { PLM_EVENT_TYPES, type PlmRevisionReleasedPayload } from "@ax/event-schema";
import { Injectable, Logger } from "@nestjs/common";
import type { Outbox } from "../../node_modules/.prisma-plm/client";
import { loadAppConfig, type AppConfig } from "../config/app-config";
import { PrismaService } from "../prisma/prisma.service";
import { publishToRedisStream } from "./redis-streams.publisher";

interface RevisionReleasedEnvelope {
  id: string;
  data: PlmRevisionReleasedPayload;
}

interface MdmItemProjectionResult {
  mdmItemId: string;
}

interface MdmRelayConfig {
  url: string;
  credentials: ServiceTokenConfig;
}

interface ServiceTokenConfig {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
}

interface ArchiveRelayConfig {
  url: string;
  credentials: ServiceTokenConfig;
}

class RelayHttpError extends Error {
  constructor(message: string, readonly terminal: boolean) {
    super(message);
  }
}

@Injectable()
export class OutboxRelay {
  private readonly logger = new Logger(OutboxRelay.name);
  private readonly config = loadAppConfig();
  private readonly serviceToken = this.serviceTokenConfig(this.config);
  private readonly mdmRelay = this.mdmRelayConfig(this.config, this.serviceToken);
  private readonly archiveRelay = this.archiveRelayConfig(this.config, this.serviceToken);
  private running = false;
  private lastPendingCount = -1;
  private lastWarningAt = 0;
  private warnedMdmRelayDisabled = false;
  private warnedArchiveRelayDisabled = false;
  private accessToken?: { value: string; expiresAt: number };

  constructor(private readonly prisma: PrismaService) {}

  async flushBatch(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      let delivered = 0;
      if (this.config.outboxTransport === "log") {
        const pending = await this.prisma.outbox.count({ where: { publishedAt: null, failedAt: null } });
        if (pending > 0 && (pending !== this.lastPendingCount || Date.now() - this.lastWarningAt >= 60_000)) {
          this.logger.warn(`${pending} outbox events are waiting for the approved broker adapter`);
          this.lastWarningAt = Date.now();
        }
        this.lastPendingCount = pending;
      } else if (this.config.outboxTransport === "redis") {
        const pending = await this.prisma.outbox.findMany({
          where: { publishedAt: null, failedAt: null },
          orderBy: { createdAt: "asc" },
          take: 100,
        });
        for (const event of pending) {
          try {
            const streamId = await publishToRedisStream(this.config.redisUrl!, this.config.redisStreamKey, {
              id: event.id,
              type: event.type,
              source: event.source,
              time: event.time.toISOString(),
              payload: JSON.stringify(event.payload),
            });
            await this.markPublished(event.id);
            this.logger.log(`Published ${event.type} to Redis Stream ${this.config.redisStreamKey} streamId=${streamId}`);
            delivered += 1;
          } catch (error) {
            await this.prisma.outbox.update({ where: { id: event.id }, data: { attempts: { increment: 1 } } });
            this.logger.error(`Redis Stream publish failed id=${event.id}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      } else {
        if (!this.mdmRelay && !this.warnedMdmRelayDisabled) {
          this.logger.warn("MDM item projection relay is disabled because its URL or service-account configuration is missing");
          this.warnedMdmRelayDisabled = true;
        }
        const pending = await this.prisma.outbox.findMany({
          where: { publishedAt: null, failedAt: null, type: PLM_EVENT_TYPES.REVISION_RELEASED },
          orderBy: { createdAt: "asc" },
          take: 100,
        });
        for (const event of pending) {
          if (await this.deliverRevisionReleased(event)) delivered += 1;
        }
      }
      await this.archiveBatch();
      return delivered;
    } finally {
      this.running = false;
    }
  }

  private async deliverRevisionReleased(event: Outbox): Promise<boolean> {
    try {
      if (!this.mdmRelay) {
        await this.deliverMes(event);
        await this.notifyQms(event);
        await this.markPublished(event.id);
        this.logger.log(`Delivered ${event.type} id=${event.id}`);
        return true;
      }

      if (!event.mesDeliveredAt) {
        await this.deliverMes(event);
        await this.prisma.outbox.updateMany({
          where: { id: event.id, mesDeliveredAt: null, failedAt: null },
          data: { mesDeliveredAt: new Date() },
        });
      }
      if (!event.mdmProjectionDeliveredAt) {
        await this.deliverMdmProjection(event);
        await this.prisma.outbox.updateMany({
          where: { id: event.id, mdmProjectionDeliveredAt: null, failedAt: null },
          data: { mdmProjectionDeliveredAt: new Date() },
        });
      }
      await this.notifyQms(event);
      await this.markPublished(event.id);
      this.logger.log(`Delivered ${event.type} to MES and MDM id=${event.id}`);
      return true;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (error instanceof RelayHttpError && error.terminal) {
        await this.prisma.outbox.updateMany({
          where: { id: event.id, publishedAt: null, failedAt: null },
          data: { failedAt: new Date(), failureReason: detail.slice(0, 500) },
        });
        this.logger.error(`Delivery stopped id=${event.id}: ${detail}`);
        return false;
      }
      await this.prisma.outbox.update({
        where: { id: event.id },
        data: { attempts: { increment: 1 } },
      });
      this.logger.error(`Delivery failed id=${event.id}: ${detail}`);
      return false;
    }
  }

  private async deliverMes(event: Outbox): Promise<void> {
    const response = await fetch(this.config.outboxHttpRevisionReleasedUrl!, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-AX-Relay": "plm-dev-http" },
      body: JSON.stringify(event.payload),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new RelayHttpError(`MES consumer returned HTTP ${response.status}`, false);
  }

  private async notifyQms(event: Outbox): Promise<void> {
    const qmsUrl = this.config.outboxHttpQmsRevisionReleasedUrl;
    if (!qmsUrl) return;
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json", "X-AX-Relay": "plm-qms-r5" };
      if (this.serviceToken) headers.Authorization = `Bearer ${await this.getAccessToken(this.serviceToken)}`;
      const response = await fetch(qmsUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(event.payload),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) this.logger.warn(`QMS R5 notification returned HTTP ${response.status} id=${event.id}`);
    } catch (error) {
      this.logger.warn(`QMS R5 notification failed id=${event.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async deliverMdmProjection(event: Outbox): Promise<void> {
    const envelope = this.revisionReleasedEnvelope(event);
    const [product, revision] = await Promise.all([
      this.prisma.product.findUnique({ where: { id: envelope.data.productId } }),
      this.prisma.itemRevision.findUnique({ where: { id: envelope.data.revisionId } }),
    ]);
    if (!product || !revision || revision.productId !== product.id) {
      throw new RelayHttpError("MDM projection source Product or Revision is unavailable", true);
    }

    const token = await this.getAccessToken(this.mdmRelay!.credentials);
    const response = await fetch(this.mdmRelay!.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "Idempotency-Key": event.id,
        "X-Trace-Id": event.id,
        "X-AX-Relay": "plm-mdm-delegation",
      },
      body: JSON.stringify({
        sourceSystem: "PLM",
        sourceRefId: product.id,
        productCode: product.productCode,
        productName: product.productName,
        productNameEn: product.productNameEn ?? undefined,
        itemType: product.productType,
        itemGroup: product.productGroup ?? undefined,
        baseUom: product.baseUom,
        spec: revision.spec ?? undefined,
        revisionCode: revision.revisionCode,
        drawingNo: revision.drawingNo ?? undefined,
        effectiveFrom: envelope.data.effectiveFrom,
        companyCode: product.companyCode,
        plantCode: product.plantCode ?? undefined,
        revisionId: revision.id,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      throw new RelayHttpError(`MDM item projection returned HTTP ${response.status}`, response.status >= 400 && response.status < 500);
    }
    const result = await response.json() as unknown;
    if (!this.isProjectionResult(result)) throw new RelayHttpError("MDM item projection response is missing mdmItemId", false);
    await this.prisma.product.updateMany({
      where: { id: product.id },
      data: { legacyMdmItemId: result.mdmItemId },
    });
  }

  private async archiveBatch(): Promise<void> {
    if (!this.archiveRelay) {
      if (!this.warnedArchiveRelayDisabled) {
        this.logger.warn("Event Archive relay is disabled because ARCHIVE_URL or service-account configuration is missing");
        this.warnedArchiveRelayDisabled = true;
      }
      return;
    }
    const pending = await this.prisma.outbox.findMany({
      where: { archivedAt: null },
      orderBy: { createdAt: "asc" },
      take: 100,
    });
    for (const event of pending) {
      await this.archiveEvent(event);
    }
  }

  private async archiveEvent(event: Outbox): Promise<void> {
    try {
      const archive = this.archiveRelay!;
      const token = await this.getAccessToken(archive.credentials);
      const response = await fetch(archive.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "X-Trace-Id": event.id,
          "X-AX-Relay": "plm-event-archive",
        },
        body: JSON.stringify(event.payload),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error(`Event Archive returned HTTP ${response.status}`);
      await this.prisma.outbox.updateMany({
        where: { id: event.id, archivedAt: null },
        data: { archivedAt: new Date() },
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      // P-B9. Archive는 업무 소비자가 아니므로 실패를 attempts·publishedAt에 기록하지 않는다.
      this.logger.error(`Archive delivery failed id=${event.id}: ${detail}`);
    }
  }

  private async getAccessToken(credentials: ServiceTokenConfig): Promise<string> {
    if (this.accessToken && this.accessToken.expiresAt > Date.now()) return this.accessToken.value;
    const response = await fetch(credentials.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      throw new RelayHttpError(`MDM relay token endpoint returned HTTP ${response.status}`, response.status >= 400 && response.status < 500);
    }
    const body = await response.json() as unknown;
    if (!this.isAccessToken(body)) throw new RelayHttpError("MDM relay token response is missing access_token", false);
    const expiresAt = this.tokenCacheExpiry(body.access_token);
    if (expiresAt > Date.now()) this.accessToken = { value: body.access_token, expiresAt };
    return body.access_token;
  }

  private revisionReleasedEnvelope(event: Outbox): RevisionReleasedEnvelope {
    const payload = event.payload as unknown;
    if (!this.isRevisionReleasedEnvelope(payload)) {
      throw new RelayHttpError("Revision Released Outbox payload is invalid for MDM projection", true);
    }
    return payload;
  }

  private async markPublished(id: string): Promise<void> {
    await this.prisma.outbox.updateMany({
      where: { id, publishedAt: null, failedAt: null },
      data: { publishedAt: new Date() },
    });
  }

  private serviceTokenConfig(config: AppConfig): ServiceTokenConfig | undefined {
    if (!config.mdmRelayTokenUrl || !config.mdmRelayClientId || !config.mdmRelayClientSecret) {
      return undefined;
    }
    return {
      tokenUrl: config.mdmRelayTokenUrl,
      clientId: config.mdmRelayClientId,
      clientSecret: config.mdmRelayClientSecret,
    };
  }

  private mdmRelayConfig(config: AppConfig, credentials: ServiceTokenConfig | undefined): MdmRelayConfig | undefined {
    if (!config.outboxHttpMdmItemProjectionUrl || !credentials) return undefined;
    return { url: config.outboxHttpMdmItemProjectionUrl, credentials };
  }

  private archiveRelayConfig(config: AppConfig, credentials: ServiceTokenConfig | undefined): ArchiveRelayConfig | undefined {
    if (!config.archiveUrl || !credentials) return undefined;
    return { url: config.archiveUrl, credentials };
  }

  private tokenCacheExpiry(token: string): number {
    try {
      const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { exp?: unknown };
      return typeof payload.exp === "number" ? payload.exp * 1000 - 30_000 : 0;
    } catch {
      return 0;
    }
  }

  private isRevisionReleasedEnvelope(value: unknown): value is RevisionReleasedEnvelope {
    if (!this.isRecord(value) || !this.isRecord(value.data)) return false;
    const data = value.data;
    return typeof value.id === "string"
      && typeof data.productId === "string"
      && typeof data.revisionId === "string"
      && typeof data.effectiveFrom === "string";
  }

  private isProjectionResult(value: unknown): value is MdmItemProjectionResult {
    return this.isRecord(value) && typeof value.mdmItemId === "string";
  }

  private isAccessToken(value: unknown): value is { access_token: string } {
    return this.isRecord(value) && typeof value.access_token === "string";
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
  }

  async getStatus() {
    const pendingWhere = { publishedAt: null, failedAt: null };
    const [pending, oldest, attempts, terminalFailures, archivePending] = await Promise.all([
      this.prisma.outbox.count({ where: pendingWhere }),
      this.prisma.outbox.findFirst({ where: pendingWhere, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
      this.prisma.outbox.aggregate({ where: pendingWhere, _max: { attempts: true } }),
      this.prisma.outbox.count({ where: { failedAt: { not: null } } }),
      this.prisma.outbox.count({ where: { archivedAt: null } }),
    ]);
    return {
      transport: this.config.outboxTransport,
      pending,
      terminalFailures,
      archivePending,
      oldestCreatedAt: oldest?.createdAt.toISOString(),
      maxAttempts: attempts._max.attempts ?? 0,
    };
  }
}
