// MDM Item Event를 WMS Active 품목·기준 UOM 검증 Projection으로 멱등 반영한다.
import {
  MDM_EVENT_TYPES,
  type ItemCreatedEvent,
  type ItemDeactivatedEvent,
  type ItemUpdatedEvent,
} from "@ax/event-schema";
import { Injectable } from "@nestjs/common";
import type { ProcessedEvent } from "../../node_modules/.prisma-wms/client";
import { createHash } from "node:crypto";
import { validate as isUuid, v7 as uuidv7 } from "uuid";
import { ProblemException } from "../common/problem-details";
import { PrismaService } from "../prisma/prisma.service";

type ItemUpsertEvent = ItemCreatedEvent | ItemUpdatedEvent;

@Injectable()
export class ItemReferenceConsumer {
  constructor(private readonly prisma: PrismaService) {}

  async handleUpsert(value: unknown) {
    this.validateEnvelope(value, [MDM_EVENT_TYPES.ITEM_CREATED, MDM_EVENT_TYPES.ITEM_UPDATED]);
    const event = value as ItemUpsertEvent;
    const hash = this.hash(event.data);
    return this.prisma.$transaction(async (tx) => {
      const processed = await tx.processedEvent.findUnique({ where: { eventId: event.id } });
      if (processed) { this.assertDuplicate(processed, event.type, event.data.id, hash); return { applied: false }; }
      const current = await tx.itemReference.findUnique({ where: { itemId: event.data.id } });
      if (current && current.companyCode !== event.data.companyCode) throw this.problem(409, "Item company cannot be changed by an update Event");
      await tx.itemReference.upsert({
        where: { itemId: event.data.id },
        create: { itemId: event.data.id, itemCode: event.data.itemCode, itemName: event.data.itemName, baseUom: event.data.baseUom, status: event.data.status, companyCode: event.data.companyCode, revision: event.data.revision, sourceUpdatedAt: new Date(event.time) },
        update: { itemCode: event.data.itemCode, itemName: event.data.itemName, baseUom: event.data.baseUom, status: event.data.status, revision: event.data.revision, sourceUpdatedAt: new Date(event.time) },
      });
      await tx.processedEvent.create({ data: { eventId: event.id, eventType: event.type, eventSource: event.source, businessKey: event.data.id, payloadHash: hash } });
      await tx.auditLog.create({ data: { id: uuidv7(), actorId: `event:${event.source}`, action: "ITEM_REFERENCE_UPSERTED", resource: "ItemReference", resourceId: event.data.id, companyCode: event.data.companyCode, detail: { status: event.data.status, revision: event.data.revision } } });
      return { applied: true };
    });
  }

  async handleDeactivated(value: unknown) {
    this.validateEnvelope(value, [MDM_EVENT_TYPES.ITEM_DEACTIVATED]);
    const event = value as ItemDeactivatedEvent;
    const hash = this.hash(event.data);
    return this.prisma.$transaction(async (tx) => {
      const processed = await tx.processedEvent.findUnique({ where: { eventId: event.id } });
      if (processed) { this.assertDuplicate(processed, event.type, event.data.id, hash); return { applied: false }; }
      const current = await tx.itemReference.findUnique({ where: { itemId: event.data.id } });
      if (!current) throw this.problem(404, "Item upsert Event must be processed before deactivation");
      await tx.itemReference.update({ where: { itemId: event.data.id }, data: { status: event.data.status, sourceUpdatedAt: new Date(event.time) } });
      await tx.processedEvent.create({ data: { eventId: event.id, eventType: event.type, eventSource: event.source, businessKey: event.data.id, payloadHash: hash } });
      await tx.auditLog.create({ data: { id: uuidv7(), actorId: `event:${event.source}`, action: "ITEM_REFERENCE_DEACTIVATED", resource: "ItemReference", resourceId: event.data.id, companyCode: current.companyCode, detail: { status: event.data.status } } });
      return { applied: true };
    });
  }

  private validateEnvelope(value: unknown, allowed: string[]): void {
    const event = value as any;
    if (event?.specversion !== "1.0" || event?.source !== "/domains/mdm" || event?.datacontenttype !== "application/json" || !allowed.includes(event?.type)) throw this.problem(400, "Invalid MDM Item CloudEvent envelope");
    if (!isUuid(event?.id) || !isUuid(event?.data?.id) || !event?.time || Number.isNaN(Date.parse(event.time))) throw this.problem(400, "Invalid MDM Item Event identity or time");
    if (event.type !== MDM_EVENT_TYPES.ITEM_DEACTIVATED && (!event.data.itemCode || !event.data.itemName || !event.data.baseUom || !event.data.companyCode || !event.data.revision)) throw this.problem(400, "Incomplete MDM Item payload");
  }
  private hash(data: object) { return createHash("sha256").update(JSON.stringify(data)).digest("hex"); }
  private assertDuplicate(p: ProcessedEvent, type: string, key: string, hash: string) { if (p.eventType !== type || p.eventSource !== "/domains/mdm" || p.businessKey !== key || p.payloadHash !== hash) throw this.problem(409, "CloudEvent id was reused with different Item payload"); }
  private problem(status: number, detail: string) { return new ProblemException({ type: "https://ax.example/problems/item-reference", title: "Item reference error", status, detail }); }
}
