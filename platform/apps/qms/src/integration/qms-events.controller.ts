// MES 생산실적 및 CRM 고객클레임 CloudEvent를 QMS에 멱등 수신·기록한다.
import { createHash } from "node:crypto";
import { Body, Controller, Headers, HttpCode, Post } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { problem } from "../common/platform";
import { PrismaService } from "../prisma/prisma";

interface CloudEventEnvelope {
  specversion?: string;
  id?: string;
  source?: string;
  type?: string;
  time?: string;
  data?: Record<string, unknown>;
}

const MES_RESULT_EVENT = "com.ax.mes.production-result.recorded.v1";
const CRM_CLAIM_EVENTS = new Set([
  "com.ax.crm.customer-claim.received.v1",
  "com.ax.crm.customer-claim.referred.v1",
]);

@Controller("internal/events")
export class QmsEventsController {
  constructor(private readonly prisma: PrismaService) {}

  @Post("mes-production-result")
  @HttpCode(200)
  async onMesProductionResult(@Body() event: CloudEventEnvelope) {
    if (!event?.id || !event?.type || !event?.data) {
      throw problem(400, "Invalid CloudEvent", "id, type, data are required");
    }
    if (event.type !== MES_RESULT_EVENT) {
      return { status: "IGNORED", eventId: event.id, type: event.type };
    }
    return this.recordEvent(event, "MES_PRODUCTION_RESULT", String(event.data.operationId ?? event.id));
  }

  @Post("crm-customer-claim")
  @HttpCode(200)
  async onCrmCustomerClaim(
    @Headers("x-internal-event-secret") secret: string | undefined,
    @Body() event: CloudEventEnvelope,
  ) {
    return this.handleCrmClaim(secret, event);
  }

  @Post("crm-customer-claim-received")
  @HttpCode(202)
  async onCrmCustomerClaimReceived(
    @Headers("x-internal-event-secret") secret: string | undefined,
    @Body() event: CloudEventEnvelope,
  ) {
    return this.handleCrmClaim(secret, event);
  }

  private async handleCrmClaim(secret: string | undefined, event: CloudEventEnvelope) {
    if (secret !== undefined) {
      this.verifySecret(secret);
    }
    if (!event?.id || !event?.type || !event?.data) {
      throw problem(400, "Invalid CloudEvent", "id, type, data are required");
    }
    if (!CRM_CLAIM_EVENTS.has(event.type)) {
      return { status: "IGNORED", eventId: event.id, type: event.type };
    }
    return this.recordCrmClaim(event);
  }

  private async recordCrmClaim(event: CloudEventEnvelope) {
    const eventId = event.id!;
    const data = event.data ?? {};
    const claimId = String(data.claimId ?? eventId);
    const qmsCorrelationId = String(data.qmsCorrelationId ?? claimId);
    const companyCode = String(data.companyCode ?? "AX");
    const payloadHash = createHash("sha256").update(JSON.stringify(data)).digest("hex");

    const existing = await this.prisma.processedEvent.findUnique({ where: { eventId } });
    if (existing) {
      return { status: "DUPLICATE", eventId };
    }

    const sevRaw = String(data.severity ?? "MAJOR").toUpperCase();
    const severity = sevRaw === "CRITICAL" ? "CRITICAL" : sevRaw === "LOW" ? "MINOR" : "MAJOR";
    const qmsCaseId = uuidv7();

    await this.prisma.$transaction(async (tx) => {
      await tx.processedEvent.create({
        data: {
          eventId,
          eventType: event.type!,
          eventSource: event.source ?? "/domains/crm",
          businessKey: claimId,
          payloadHash,
        },
      });
      await tx.nonconformance.create({
        data: {
          id: qmsCaseId,
          companyCode,
          sourceType: "CUSTOMER_CLAIM",
          severity: severity as never,
          description: String(data.title ?? `CRM Customer Claim ${claimId}`),
          affectedReference: {
            source: "CRM",
            claimId,
            qmsCorrelationId,
            erpCustomerId: data.erpCustomerId ?? null,
            productId: data.productId ?? null,
          } as never,
          raisedBy: "svc:crm-claim-consumer",
        },
      });
      await tx.auditLog.create({
        data: {
          id: uuidv7(),
          actorId: "svc:event-consumer",
          roles: ["qms:system"],
          action: "CUSTOMER_CLAIM_CASE_TRIGGERED",
          resource: "CRM_CUSTOMER_CLAIM",
          resourceId: claimId,
          companyCode,
          reason: `${event.type} 수신 → NCR Case(${qmsCaseId}) 생성`,
          after: { ...data, qmsCaseId, qmsCorrelationId } as never,
          traceId: eventId,
        },
      });
    });

    return { status: "APPLIED", eventId, action: "CUSTOMER_CLAIM_CASE_TRIGGERED", businessKey: claimId, qmsCaseId, qmsCorrelationId };
  }

  @Post("mdm-item-upserted")
  @HttpCode(200)
  async onMdmItemUpserted(
    @Headers("x-internal-event-secret") secret: string | undefined,
    @Body() event: CloudEventEnvelope,
  ) {
    this.verifySecret(secret);
    if (!event?.id || !event?.type || !event?.data) {
      throw problem(400, "Invalid CloudEvent", "id, type, data are required");
    }
    const d = event.data;
    const itemId = String(d.id ?? "");
    const itemCode = String(d.itemCode ?? "");
    const itemName = String(d.itemName ?? "");
    if (!itemId || !itemCode || !itemName) {
      throw problem(400, "Invalid MDM Item", "id, itemCode, itemName are required");
    }
    const existing = await this.prisma.processedEvent.findUnique({ where: { eventId: event.id } });
    if (existing) {
      return { status: "DUPLICATE", eventId: event.id };
    }
    const payloadHash = createHash("sha256").update(JSON.stringify(d)).digest("hex");
    const eventTime = event.time ? new Date(event.time) : new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO qms.item_references (item_id, item_code, item_name, item_type, base_uom, revision, status, company_code, source_updated_at)
        VALUES (${itemId}::uuid, ${itemCode}, ${itemName}, ${String(d.itemType ?? "PRODUCT")}, ${String(d.baseUom ?? "EA")}, ${String(d.revision ?? "A")}, ${String(d.status ?? "ACTIVE")}, ${String(d.companyCode ?? "AX")}, ${eventTime})
        ON CONFLICT (item_id) DO UPDATE SET
          item_code = EXCLUDED.item_code,
          item_name = EXCLUDED.item_name,
          item_type = EXCLUDED.item_type,
          base_uom = EXCLUDED.base_uom,
          revision = EXCLUDED.revision,
          status = EXCLUDED.status,
          company_code = EXCLUDED.company_code,
          source_updated_at = EXCLUDED.source_updated_at
        WHERE qms.item_references.source_updated_at <= EXCLUDED.source_updated_at
      `;
      await tx.processedEvent.create({
        data: {
          eventId: event.id!,
          eventType: event.type!,
          eventSource: event.source ?? "/domains/mdm",
          businessKey: itemCode,
          payloadHash,
        },
      });
    });
    return { status: "APPLIED", eventId: event.id, itemCode };
  }

  // MDM 거래처 Projection (MASTER_DATA_STANDARD v1 G7). version 단조 가드로 역순 이벤트를 무시한다.
  @Post("mdm-partner-upserted")
  @HttpCode(200)
  async onMdmPartnerUpserted(
    @Headers("x-internal-event-secret") secret: string | undefined,
    @Body() event: CloudEventEnvelope,
  ) {
    this.verifySecret(secret);
    if (!event?.id || !event?.type || !event?.data) {
      throw problem(400, "Invalid CloudEvent", "id, type, data are required");
    }
    const d = event.data;
    const partnerId = String(d.id ?? "");
    const partnerCode = String(d.partnerCode ?? "");
    const partnerName = String(d.partnerName ?? "");
    if (!partnerId || !partnerCode || !partnerName) {
      throw problem(400, "Invalid MDM Partner", "id, partnerCode, partnerName are required");
    }
    const existing = await this.prisma.processedEvent.findUnique({ where: { eventId: event.id } });
    if (existing) {
      return { status: "DUPLICATE", eventId: event.id };
    }
    const roles = (Array.isArray(d.roles) ? d.roles : [])
      .filter((r: { role?: string; isActive?: boolean }) => r?.role && r.isActive !== false)
      .map((r: { role: string }) => r.role)
      .join(",");
    const version = Number.isInteger(d.version) ? Number(d.version) : 0;
    const payloadHash = createHash("sha256").update(JSON.stringify(d)).digest("hex");
    const eventTime = event.time ? new Date(event.time) : new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO qms.partner_references (partner_id, partner_code, partner_name, roles, status, company_code, source_version, source_updated_at)
        VALUES (${partnerId}::uuid, ${partnerCode}, ${partnerName}, ${roles}, ${String(d.status ?? "ACTIVE")}, ${String(d.companyCode ?? "AX")}, ${version}, ${eventTime})
        ON CONFLICT (partner_id) DO UPDATE SET
          partner_code = EXCLUDED.partner_code,
          partner_name = EXCLUDED.partner_name,
          roles = EXCLUDED.roles,
          status = EXCLUDED.status,
          company_code = EXCLUDED.company_code,
          source_version = EXCLUDED.source_version,
          source_updated_at = EXCLUDED.source_updated_at
        WHERE qms.partner_references.source_version <= EXCLUDED.source_version
      `;
      await tx.processedEvent.create({
        data: {
          eventId: event.id!,
          eventType: event.type!,
          eventSource: event.source ?? "/domains/mdm",
          businessKey: partnerCode,
          payloadHash,
        },
      });
    });
    return { status: "APPLIED", eventId: event.id, partnerCode };
  }

  @Post("mdm-item-deactivated")
  @HttpCode(200)
  async onMdmItemDeactivated(
    @Headers("x-internal-event-secret") secret: string | undefined,
    @Body() event: CloudEventEnvelope,
  ) {
    this.verifySecret(secret);
    if (!event?.id || !event?.type || !event?.data) {
      throw problem(400, "Invalid CloudEvent", "id, type, data are required");
    }
    const itemId = String(event.data.id ?? "");
    if (!itemId) {
      throw problem(400, "Invalid MDM Item", "id is required");
    }
    const existing = await this.prisma.processedEvent.findUnique({ where: { eventId: event.id } });
    if (existing) {
      return { status: "DUPLICATE", eventId: event.id };
    }
    const payloadHash = createHash("sha256").update(JSON.stringify(event.data)).digest("hex");
    const eventTime = event.time ? new Date(event.time) : new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE qms.item_references
        SET status = ${String(event.data?.status ?? "INACTIVE")}, source_updated_at = ${eventTime}
        WHERE item_id = ${itemId}::uuid AND source_updated_at <= ${eventTime}
      `;
      await tx.processedEvent.create({
        data: {
          eventId: event.id!,
          eventType: event.type!,
          eventSource: event.source ?? "/domains/mdm",
          businessKey: String(event.data?.itemCode ?? itemId),
          payloadHash,
        },
      });
    });
    return { status: "APPLIED", eventId: event.id, itemId };
  }

  private verifySecret(provided: string | undefined): void {
    const expected = process.env.INTERNAL_EVENT_SECRET?.trim() || "";
    if (expected && provided !== expected) {
      throw problem(401, "Unauthorized", "invalid X-Internal-Event-Secret");
    }
  }

  private async recordEvent(event: CloudEventEnvelope, resource: string, businessKey: string) {
    const eventId = event.id!;
    const payloadHash = createHash("sha256").update(JSON.stringify(event.data ?? {})).digest("hex");
    const existing = await this.prisma.processedEvent.findUnique({ where: { eventId } });
    if (existing) {
      return { status: "DUPLICATE", eventId };
    }

    const defectQty = Number(event.data?.defectQty ?? 0);
    const action =
      resource === "MES_PRODUCTION_RESULT"
        ? defectQty > 0
          ? "IN_PROCESS_INSPECTION_NCR_TRIGGERED"
          : "IN_PROCESS_INSPECTION_RECORDED"
        : "CUSTOMER_CLAIM_CASE_TRIGGERED";

    await this.prisma.$transaction(async (tx) => {
      await tx.processedEvent.create({
        data: {
          eventId,
          eventType: event.type!,
          eventSource: event.source ?? "unknown",
          businessKey,
          payloadHash,
        },
      });
      await tx.auditLog.create({
        data: {
          id: uuidv7(),
          actorId: "svc:event-consumer",
          roles: ["qms:system"],
          action,
          resource,
          resourceId: businessKey,
          companyCode: String(event.data?.companyCode ?? "AX"),
          reason: `${event.type} 수신 (defectQty=${defectQty})`,
          after: (event.data ?? {}) as never,
          traceId: eventId,
        },
      });
    });

    return { status: "APPLIED", eventId, action, businessKey };
  }
}
