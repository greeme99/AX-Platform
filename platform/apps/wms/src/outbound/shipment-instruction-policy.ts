// ERP 출하지시 Envelope 검증과 WMS Projection 버전 전이 규칙을 순수 함수로 정의한다.
import {
  ERP_EVENT_TYPES,
  type ShipmentInstructionCancelledEvent,
  type ShipmentInstructionIssuedEvent,
} from "@ax/event-schema";
import { validate as isUuid } from "uuid";

export const OUTBOUND_STATUSES = [
  "RECEIVED",
  "ALLOCATED",
  "PARTIALLY_ALLOCATED",
  "PICKING",
  "READY",
  "PARTIALLY_ISSUED",
  "ISSUED",
  "CANCELLED",
] as const;
export type OutboundStatus = (typeof OUTBOUND_STATUSES)[number];
export type RevisionDecision = "CREATE" | "UPDATE" | "DUPLICATE" | "STALE" | "REJECT_STARTED";

const POSITIVE_QUANTITY = /^[0-9]+(?:\.[0-9]+)?$/;

export function decideRevision(
  currentVersion: number | null,
  currentStatus: OutboundStatus | null,
  incomingVersion: number,
): RevisionDecision {
  if (currentVersion === null) return "CREATE";
  if (incomingVersion === currentVersion) return "DUPLICATE";
  if (incomingVersion < currentVersion) return "STALE";
  return currentStatus === "RECEIVED" ? "UPDATE" : "REJECT_STARTED";
}

export function validateIssuedEvent(value: unknown): asserts value is ShipmentInstructionIssuedEvent {
  const event = value as Partial<ShipmentInstructionIssuedEvent>;
  if (event.specversion !== "1.0" || event.source !== "/domains/erp" || event.datacontenttype !== "application/json") {
    throw new Error("Invalid ERP CloudEvent envelope");
  }
  if (!event.time || Number.isNaN(Date.parse(event.time))) throw new Error("Invalid CloudEvent time");
  if (event.type !== ERP_EVENT_TYPES.SHIPMENT_INSTRUCTION_ISSUED) throw new Error("Invalid shipment instruction event type");
  if (!event.id || !isUuid(event.id)) throw new Error("Event id must be UUID");
  const data = event.data;
  if (!data || !isUuid(data.shipmentInstructionId) || !isUuid(data.salesOrderId)) throw new Error("Invalid shipment instruction identifiers");
  if (!data.shipmentInstructionNo || !data.companyCode || !data.warehouseCode) throw new Error("Missing shipment instruction identity");
  if (!Number.isInteger(data.version) || data.version < 1 || Number.isNaN(Date.parse(data.requestedShipAt))) {
    throw new Error("Invalid shipment instruction version or requestedShipAt");
  }
  if (!Array.isArray(data.lines) || data.lines.length === 0) throw new Error("Shipment instruction requires lines");
  const sourceLines = new Set<string>();
  for (const line of data.lines) {
    if (!isUuid(line.lineId) || !isUuid(line.salesOrderLineId) || !isUuid(line.itemId)) throw new Error("Invalid shipment line identifiers");
    if (sourceLines.has(line.lineId)) throw new Error("Duplicate shipment lineId");
    sourceLines.add(line.lineId);
    if (!POSITIVE_QUANTITY.test(line.quantity) || Number(line.quantity) <= 0) throw new Error("Shipment line quantity must be positive");
    if (!line.uom) throw new Error("Shipment line UOM is required");
    if (line.lotPolicy && !["NONE", "FIFO", "FEFO"].includes(line.lotPolicy)) throw new Error("Invalid lot policy");
  }
}

export function validateCancelledEvent(value: unknown): asserts value is ShipmentInstructionCancelledEvent {
  const event = value as Partial<ShipmentInstructionCancelledEvent>;
  if (event.specversion !== "1.0" || event.source !== "/domains/erp" || event.datacontenttype !== "application/json") {
    throw new Error("Invalid ERP CloudEvent envelope");
  }
  if (!event.time || Number.isNaN(Date.parse(event.time))) throw new Error("Invalid CloudEvent time");
  if (event.type !== ERP_EVENT_TYPES.SHIPMENT_INSTRUCTION_CANCELLED) throw new Error("Invalid cancellation event type");
  if (!event.id || !isUuid(event.id)) throw new Error("Event id must be UUID");
  if (!event.data || !isUuid(event.data.shipmentInstructionId) || !Number.isInteger(event.data.version) || event.data.version < 1) {
    throw new Error("Invalid cancellation payload");
  }
}
