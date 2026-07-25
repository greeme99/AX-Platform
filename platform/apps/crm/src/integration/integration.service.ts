// ERP·QMS·WMS Event를 멱등 처리하고 Customer 360 Shadow Projection을 갱신한다.
import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-crm/client";
import { problem } from "../common/platform";
import { loadAppConfig } from "../config/app-config";
import { PrismaService } from "../prisma/prisma";

export interface CloudEventInput {
  specversion: "1.0";
  id: string;
  source: string;
  type: string;
  time: string;
  datacontenttype: "application/json";
  data: Record<string, unknown>;
}

@Injectable()
export class IntegrationService {
  private readonly config = loadAppConfig();
  constructor(private readonly prisma: PrismaService) {}

  private value(data: Record<string, unknown>, key: string) {
    const value = data[key]; if (typeof value !== "string" || !value) throw problem(400, "Invalid event payload", `${key} is required`); return value;
  }
  private optional(data: Record<string, unknown>, key: string) { const value = data[key]; return typeof value === "string" && value ? value : undefined; }
  private version(data: Record<string, unknown>) { const value = data.version; return typeof value === "number" && Number.isInteger(value) ? value : undefined; }
  private async ref(tx: Prisma.TransactionClient, companyCode: string, sourceSystem: "ERP" | "QMS" | "WMS", referenceType: string, referenceId: string, erpCustomerId: string, sourceVersion: number | undefined, eventTime: Date) {
    await tx.externalReferenceProjection.upsert({
      where: { companyCode_sourceSystem_referenceType_referenceId: { companyCode, sourceSystem, referenceType, referenceId } },
      create: { id: uuidv7(), companyCode, sourceSystem, referenceType, referenceId, erpCustomerId, sourceVersion, lastEventAt: eventTime },
      update: { erpCustomerId, sourceVersion, lastEventAt: eventTime },
    });
  }
  private async timeline(tx: Prisma.TransactionClient, event: CloudEventInput, companyCode: string, erpCustomerId: string, sourceSystem: "ERP" | "QMS" | "WMS", sourceId: string, summary: string, sourceVersion?: number) {
    await tx.timelineEntry.upsert({
      where: { dedupKey: `${event.source}:${event.type}:${sourceId}:${sourceVersion ?? event.id}` },
      create: { id: uuidv7(), dedupKey: `${event.source}:${event.type}:${sourceId}:${sourceVersion ?? event.id}`, companyCode, erpCustomerId, sourceSystem, sourceType: event.type, sourceId, sourceVersion, occurredAt: new Date(event.time), summary },
      update: {},
    });
  }

  async consume(event: CloudEventInput) {
    if (event.specversion !== "1.0" || event.datacontenttype !== "application/json") throw problem(400, "CloudEvents 1.0 JSON required");
    if (!event.id || !event.source || !event.type || Number.isNaN(Date.parse(event.time))) throw problem(400, "Invalid CloudEvent envelope");
    const payloadHash = createHash("sha256").update(JSON.stringify(event.data)).digest("hex");
    const existing = await this.prisma.processedEvent.findUnique({ where: { eventId: event.id } });
    if (existing) {
      if (existing.payloadHash !== payloadHash) throw problem(409, "Event ID payload conflict");
      return { duplicate: true, eventId: event.id };
    }
    return this.prisma.$transaction(async (tx) => {
      const data = event.data; const companyCode = this.value(data, "companyCode"); const sourceVersion = this.version(data); const eventTime = new Date(event.time);
      if (event.type === "com.ax.erp.customer.updated.v1") {
        const erpCustomerId = this.value(data, "erpCustomerId");
        const prior = await tx.accountProjection.findUnique({ where: { companyCode_erpCustomerId: { companyCode, erpCustomerId } } });
        if (!prior?.sourceVersion || !sourceVersion || sourceVersion >= prior.sourceVersion) await tx.accountProjection.upsert({ where: { companyCode_erpCustomerId: { companyCode, erpCustomerId } }, create: { id: uuidv7(), companyCode, erpCustomerId, customerCode: this.optional(data, "customerCode"), customerName: this.optional(data, "customerName"), status: this.optional(data, "status"), sourceVersion, lastEventAt: eventTime }, update: { customerCode: this.optional(data, "customerCode"), customerName: this.optional(data, "customerName"), status: this.optional(data, "status"), sourceVersion, lastEventAt: eventTime } });
      } else if (["com.ax.erp.sales-order.confirmed.v1", "com.ax.erp.sales-order.cancelled.v1"].includes(event.type)) {
        const erpCustomerId = this.value(data, "customerId"); const orderId = this.value(data, "id");
        await this.ref(tx, companyCode, "ERP", "SalesOrder", orderId, erpCustomerId, sourceVersion, eventTime);
        const lines = Array.isArray(data.lines) ? data.lines : [];
        for (const line of lines) if (line && typeof line === "object" && typeof (line as Record<string, unknown>).lineId === "string") await this.ref(tx, companyCode, "ERP", "SalesOrderLine", (line as Record<string, string>).lineId, erpCustomerId, sourceVersion, eventTime);
        await this.timeline(tx, event, companyCode, erpCustomerId, "ERP", orderId, `${event.type.endsWith("confirmed.v1") ? "수주 확정" : "수주 취소"}: ${this.optional(data, "orderNo") ?? orderId}`, sourceVersion);
      } else if (event.type === "com.ax.erp.shipment-instruction.issued.v1") {
        const salesOrderId = this.value(data, "salesOrderId"); const parent = await tx.externalReferenceProjection.findUnique({ where: { companyCode_sourceSystem_referenceType_referenceId: { companyCode, sourceSystem: "ERP", referenceType: "SalesOrder", referenceId: salesOrderId } } });
        if (!parent) throw problem(409, "Sales Order correlation missing");
        const instructionId = this.value(data, "shipmentInstructionId"); await this.ref(tx, companyCode, "ERP", "ShipmentInstruction", instructionId, parent.erpCustomerId, sourceVersion, eventTime);
        const lines = Array.isArray(data.lines) ? data.lines : [];
        for (const line of lines) if (line && typeof line === "object" && typeof (line as Record<string, unknown>).lineId === "string") await this.ref(tx, companyCode, "ERP", "ShipmentInstructionLine", (line as Record<string, string>).lineId, parent.erpCustomerId, sourceVersion, eventTime);
      } else if (event.type === "com.ax.erp.invoice.issued.v1") {
        const erpCustomerId = this.value(data, "customerId"); const invoiceId = this.value(data, "id");
        await this.timeline(tx, event, companyCode, erpCustomerId, "ERP", invoiceId, `Invoice 발행: ${this.optional(data, "invoiceNo") ?? invoiceId}`, sourceVersion);
      } else if (event.type === "com.ax.wms.goods-issue.recorded.v1") {
        const refId = this.value(data, "refId"); const correlation = await tx.externalReferenceProjection.findUnique({ where: { companyCode_sourceSystem_referenceType_referenceId: { companyCode, sourceSystem: "ERP", referenceType: "ShipmentInstructionLine", referenceId: refId } } });
        if (!correlation) throw problem(409, "Shipment Instruction correlation missing");
        const issueId = this.value(data, "id"); await this.timeline(tx, event, companyCode, correlation.erpCustomerId, "WMS", issueId, `Goods Issue 기록: ${issueId}`, sourceVersion);
      } else if (event.type === "com.ax.erp.crm-handoff.completed.v1") {
        const correlationId = this.value(data, "correlationId"); const status = this.value(data, "status"); if (!["ACCEPTED", "REJECTED"].includes(status)) throw problem(400, "Invalid Handoff status");
        const handoff = await tx.externalHandoff.findUnique({ where: { correlationId } }); if (!handoff || handoff.companyCode !== companyCode) throw problem(404, "Handoff correlation not found");
        await tx.externalHandoff.update({ where: { id: handoff.id }, data: { status: status as "ACCEPTED" | "REJECTED", externalId: this.optional(data, "externalId"), lastError: this.optional(data, "reason"), completedAt: new Date(), attemptCount: { increment: 1 } } });
        await tx.opportunity.update({ where: { id: handoff.opportunityId }, data: { handoffStatus: status as "ACCEPTED" | "REJECTED", erpReferenceId: this.optional(data, "externalId"), version: { increment: 1 } } });
      } else if (event.type === "com.ax.qms.customer-claim.status-changed.v1") {
        const qmsCorrelationId = this.value(data, "qmsCorrelationId"); const claim = await tx.customerClaim.findUnique({ where: { qmsCorrelationId } }); if (!claim || claim.companyCode !== companyCode) throw problem(404, "Claim correlation not found");
        await tx.customerClaim.update({ where: { id: claim.id }, data: { qmsCaseId: this.optional(data, "qmsCaseId"), status: "RESPONSE_READY", customerCommunicationStatus: "READY", version: { increment: 1 } } });
        await this.timeline(tx, event, companyCode, claim.erpCustomerId, "QMS", this.optional(data, "qmsCaseId") ?? qmsCorrelationId, "품질조사 고객 회신 준비", sourceVersion);
      } else if (event.type === "com.ax.qms.capa.completed.v1") {
        const claimId = this.optional(data, "claimId"); if (claimId) { const claim = await tx.customerClaim.findFirst({ where: { id: claimId, companyCode } }); if (claim) await this.timeline(tx, event, companyCode, claim.erpCustomerId, "QMS", this.value(data, "capaId"), "CAPA 완료", sourceVersion); }
      } else throw problem(422, "Unsupported Event type", event.type);
      await tx.processedEvent.create({ data: { eventId: event.id, eventType: event.type, eventSource: event.source, businessKey: `${companyCode}:${this.optional(data, "id") ?? this.optional(data, "claimId") ?? event.id}`, payloadHash, sourceVersion } });
      return { duplicate: false, eventId: event.id };
    });
  }

  async relayShadow() {
    const pending = await this.prisma.outbox.findMany({ where: { publishedAt: null }, orderBy: { createdAt: "asc" }, take: 100 });
    if (this.config.outboxTransport !== "shadow") return { mode: this.config.outboxTransport, delivered: 0, pending: pending.length };
    const now = new Date(); if (pending.length) await this.prisma.outbox.updateMany({ where: { id: { in: pending.map((row) => row.id) }, publishedAt: null }, data: { publishedAt: now, attempts: { increment: 1 } } });
    return { mode: "shadow", delivered: pending.length, liveExternalDelivery: false, eventIds: pending.map((row) => row.id) };
  }
}
