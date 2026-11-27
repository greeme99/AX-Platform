// MES 생산실적 및 CRM 고객클레임 CloudEvent를 QMS에 멱등 수신·기록한다.
import { createHash } from "node:crypto";
import { Body, Controller, HttpCode, Post } from "@nestjs/common";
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
const CRM_CLAIM_EVENT = "com.ax.crm.customer-claim.received.v1";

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
  async onCrmCustomerClaim(@Body() event: CloudEventEnvelope) {
    if (!event?.id || !event?.type || !event?.data) {
      throw problem(400, "Invalid CloudEvent", "id, type, data are required");
    }
    if (event.type !== CRM_CLAIM_EVENT) {
      return { status: "IGNORED", eventId: event.id, type: event.type };
    }
    return this.recordEvent(event, "CRM_CUSTOMER_CLAIM", String(event.data.claimId ?? event.id));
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
          companyCode: String(event.data?.companyCode ?? "1000"),
          reason: `${event.type} 수신 (defectQty=${defectQty})`,
          after: (event.data ?? {}) as never,
          traceId: eventId,
        },
      });
    });

    return { status: "APPLIED", eventId, action, businessKey };
  }
}
