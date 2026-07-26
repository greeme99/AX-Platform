// ERP 출하지시 issued/cancelled Event를 멱등하게 OutboundOrder Projection으로 반영한다.
import {
  type ShipmentInstructionCancelledEvent,
  type ShipmentInstructionIssuedEvent,
} from "@ax/event-schema";
import { Injectable } from "@nestjs/common";
import { Prisma, type ProcessedEvent } from "../../node_modules/.prisma-wms/client";
import { createHash } from "node:crypto";
import { v7 as uuidv7 } from "uuid";
import { ProblemException } from "../common/problem-details";
import { PrismaService } from "../prisma/prisma.service";
import { OutboundService, type OutboundWithLines } from "./outbound.service";
import type { OutboundOrderView } from "./outbound.types";
import {
  decideRevision,
  validateCancelledEvent,
  validateIssuedEvent,
  type OutboundStatus,
} from "./shipment-instruction-policy";

@Injectable()
export class ShipmentInstructionConsumer {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbound: OutboundService,
  ) {}

  async handleIssued(value: unknown): Promise<OutboundOrderView> {
    try { validateIssuedEvent(value); } catch (error) { throw this.invalidEvent(error); }
    const event: ShipmentInstructionIssuedEvent = value;
    const payloadHash = this.payloadHash(event.data);

    try {
      const order = await this.prisma.$transaction(async (tx) => {
        const processed = await tx.processedEvent.findUnique({ where: { eventId: event.id } });
        if (processed) {
          this.assertDuplicateMatches(processed, event.type, event.source, event.data.shipmentInstructionId, payloadHash);
          return this.findByInstruction(tx, event.data.shipmentInstructionId);
        }

        await this.assertActiveItems(tx, event);

        const current = await tx.outboundOrder.findUnique({
          where: { shipmentInstructionId: event.data.shipmentInstructionId },
          include: { lines: true },
        });
        if (current && (
          current.companyCode !== event.data.companyCode ||
          current.salesOrderId !== event.data.salesOrderId ||
          current.shipmentInstructionNo !== event.data.shipmentInstructionNo
        )) {
          throw new ProblemException({
            type: "https://ax.example/problems/outbound-identity-conflict",
            title: "Shipment identity conflict",
            status: 409,
            detail: "A revision cannot change company, sales order, or shipment instruction number",
          });
        }
        const decision = decideRevision(
          current?.sourceVersion ?? null,
          (current?.status as OutboundStatus | undefined) ?? null,
          event.data.version,
        );
        if (decision === "REJECT_STARTED") {
          throw new ProblemException({
            type: "https://ax.example/problems/outbound-revision-started",
            title: "Shipment revision rejected",
            status: 409,
            detail: `Outbound processing already started with status ${current?.status}`,
          });
        }

        let result: OutboundWithLines;
        if (decision === "CREATE") {
          result = await tx.outboundOrder.create({
            data: {
              id: uuidv7(),
              shipmentInstructionId: event.data.shipmentInstructionId,
              shipmentInstructionNo: event.data.shipmentInstructionNo,
              sourceVersion: event.data.version,
              companyCode: event.data.companyCode,
              warehouseCode: event.data.warehouseCode,
              salesOrderId: event.data.salesOrderId,
              requestedShipAt: new Date(event.data.requestedShipAt),
              lines: { create: this.lineCreates(event) },
            },
            include: { lines: true },
          });
        } else if (decision === "UPDATE") {
          await tx.outboundOrderLine.deleteMany({ where: { outboundOrderId: current!.id } });
          result = await tx.outboundOrder.update({
            where: { id: current!.id },
            data: {
              shipmentInstructionNo: event.data.shipmentInstructionNo,
              sourceVersion: event.data.version,
              companyCode: event.data.companyCode,
              warehouseCode: event.data.warehouseCode,
              salesOrderId: event.data.salesOrderId,
              requestedShipAt: new Date(event.data.requestedShipAt),
              updatedAt: new Date(),
              lines: { create: this.lineCreates(event) },
            },
            include: { lines: true },
          });
        } else {
          result = current!;
        }

        if (decision === "CREATE" || decision === "UPDATE") {
          await tx.auditLog.create({
            data: {
              id: uuidv7(),
              actorId: `event:${event.source}`,
              action: decision === "CREATE" ? "OUTBOUND_RECEIVED" : "OUTBOUND_REVISED",
              resource: "OutboundOrder",
              resourceId: result.id,
              companyCode: result.companyCode,
              detail: { eventId: event.id, sourceVersion: event.data.version },
            },
          });
        }
        await tx.processedEvent.create({
          data: {
            eventId: event.id,
            eventType: event.type,
            eventSource: event.source,
            businessKey: event.data.shipmentInstructionId,
            payloadHash,
          },
        });
        return result;
      });
      return this.outbound.toView(order);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const processed = await this.prisma.processedEvent.findUnique({ where: { eventId: event.id } });
        if (processed) {
          this.assertDuplicateMatches(processed, event.type, event.source, event.data.shipmentInstructionId, payloadHash);
          const order = await this.prisma.outboundOrder.findUnique({
            where: { shipmentInstructionId: event.data.shipmentInstructionId },
            include: { lines: true },
          });
          if (order) return this.outbound.toView(order);
        }
      }
      throw error;
    }
  }

  async handleCancelled(value: unknown): Promise<OutboundOrderView> {
    try { validateCancelledEvent(value); } catch (error) { throw this.invalidEvent(error); }
    const event: ShipmentInstructionCancelledEvent = value;
    const payloadHash = this.payloadHash(event.data);
    const order = await this.prisma.$transaction(async (tx) => {
      const processed = await tx.processedEvent.findUnique({ where: { eventId: event.id } });
      if (processed) {
        this.assertDuplicateMatches(processed, event.type, event.source, event.data.shipmentInstructionId, payloadHash);
        return this.findByInstruction(tx, event.data.shipmentInstructionId);
      }
      const current = await this.findByInstruction(tx, event.data.shipmentInstructionId);
      if (event.data.version < current.sourceVersion) {
        await tx.processedEvent.create({
          data: { eventId: event.id, eventType: event.type, eventSource: event.source, businessKey: event.data.shipmentInstructionId, payloadHash },
        });
        return current;
      }
      if (current.status !== "RECEIVED") {
        throw new ProblemException({
          type: "https://ax.example/problems/outbound-cancel-started",
          title: "Shipment cancellation rejected",
          status: 409,
          detail: `Outbound processing already started with status ${current.status}`,
        });
      }
      const cancelled = await tx.outboundOrder.update({
        where: { id: current.id },
        data: { status: "CANCELLED", sourceVersion: event.data.version, updatedAt: new Date() },
        include: { lines: true },
      });
      await tx.auditLog.create({
        data: {
          id: uuidv7(),
          actorId: `event:${event.source}`,
          action: "OUTBOUND_CANCELLED",
          resource: "OutboundOrder",
          resourceId: cancelled.id,
          companyCode: cancelled.companyCode,
          detail: { eventId: event.id, sourceVersion: event.data.version, reason: event.data.reason ?? null },
        },
      });
      await tx.processedEvent.create({
        data: { eventId: event.id, eventType: event.type, eventSource: event.source, businessKey: event.data.shipmentInstructionId, payloadHash },
      });
      return cancelled;
    });
    return this.outbound.toView(order);
  }

  private lineCreates(event: ShipmentInstructionIssuedEvent) {
    return event.data.lines.map((line) => ({
      id: uuidv7(),
      sourceLineId: line.lineId,
      salesOrderLineId: line.salesOrderLineId,
      itemId: line.itemId,
      instructedQty: new Prisma.Decimal(line.quantity),
      uom: line.uom,
      lotPolicy: line.lotPolicy ?? "NONE",
    }));
  }

  private async assertActiveItems(tx: Prisma.TransactionClient, event: ShipmentInstructionIssuedEvent): Promise<void> {
    const ids = [...new Set(event.data.lines.map((line) => line.itemId))];
    const items = await tx.itemReference.findMany({ where: { itemId: { in: ids } } });
    const byId = new Map(items.map((item) => [item.itemId, item]));
    for (const line of event.data.lines) {
      const item = byId.get(line.itemId);
      if (!item || item.companyCode !== event.data.companyCode || item.status !== "ACTIVE") {
        throw new ProblemException({ type: "https://ax.example/problems/outbound-item", title: "Outbound item is not active", status: 409, detail: `Item ${line.itemId} is not ACTIVE in the WMS MDM projection` });
      }
      if (item.baseUom !== line.uom) {
        throw new ProblemException({ type: "https://ax.example/problems/outbound-uom", title: "Outbound UOM mismatch", status: 409, detail: `Item ${line.itemId} requires base UOM ${item.baseUom}` });
      }
    }
  }

  private async findByInstruction(tx: Prisma.TransactionClient, shipmentInstructionId: string): Promise<OutboundWithLines> {
    const order = await tx.outboundOrder.findUnique({ where: { shipmentInstructionId }, include: { lines: true } });
    if (!order) {
      throw new ProblemException({
        type: "https://ax.example/problems/outbound-not-found",
        title: "Outbound order not found",
        status: 404,
        detail: "The issued event must be processed before cancellation",
      });
    }
    return order;
  }

  private invalidEvent(error: unknown): ProblemException {
    return new ProblemException({
      type: "https://ax.example/problems/invalid-event",
      title: "Invalid ERP shipment event",
      status: 400,
      detail: error instanceof Error ? error.message : "Unknown event validation error",
    });
  }

  private payloadHash(data: object): string {
    return createHash("sha256").update(JSON.stringify(data)).digest("hex");
  }

  private assertDuplicateMatches(
    processed: ProcessedEvent,
    eventType: string,
    eventSource: string,
    businessKey: string,
    payloadHash: string,
  ): void {
    if (
      processed.eventType !== eventType ||
      processed.eventSource !== eventSource ||
      processed.businessKey !== businessKey ||
      processed.payloadHash !== payloadHash
    ) {
      throw new ProblemException({
        type: "https://ax.example/problems/event-id-conflict",
        title: "CloudEvent id conflict",
        status: 409,
        detail: "The Event id was already used with different metadata or payload",
      });
    }
  }
}
