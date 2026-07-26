// Picking과 Goods Issue를 Allocation·Balance·Ledger·Outbox에 원자 반영한다.
import { WMS_EVENT_TYPES } from "@ax/event-schema";
import { Injectable } from "@nestjs/common";
import { Prisma } from "../../node_modules/.prisma-wms/client";
import { v7 as uuidv7 } from "uuid";
import { EventPublisher } from "../common/event-publisher.service";
import { ProblemException } from "../common/problem-details";
import { PrismaService } from "../prisma/prisma.service";
import type { ConfirmGoodsIssueDto, ConfirmPickDto } from "./dto/fulfillment.dto";
import { GoodsIssueEventFactory } from "./goods-issue-event.factory";
import { OutboundService } from "./outbound.service";

@Injectable()
export class FulfillmentService {
  constructor(private readonly prisma: PrismaService, private readonly outbound: OutboundService, private readonly factory: GoodsIssueEventFactory, private readonly events: EventPublisher) {}

  async confirmPick(id: string, dto: ConfirmPickDto, companyCode: string | undefined, actorId: string) {
    this.uniqueLines(dto.lines.map((line) => line.outboundLineId));
    const result = await this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findFirst({ where: { id, ...(companyCode ? { companyCode } : {}) }, include: { lines: true } });
      if (!order) throw this.problem(404, "Outbound order not found");
      if (!["ALLOCATED", "PARTIALLY_ALLOCATED", "PICKING"].includes(order.status)) throw this.problem(409, `Picking is not allowed in status ${order.status}`);
      const lineIds = new Set(order.lines.map((line) => line.id));
      for (const input of dto.lines) {
        if (!lineIds.has(input.outboundLineId)) throw this.problem(409, "Pick Line does not belong to the OutboundOrder");
        if (input.serialNos?.length) throw this.problem(409, "Serial picking is blocked until the Serial policy is approved");
        const quantity = new Prisma.Decimal(input.quantity);
        if (quantity.lte(0)) throw this.problem(400, "Pick quantity must be positive");
        const allocation = await tx.stockAllocation.findFirst({
          where: { outboundLineId: input.outboundLineId, stockBalance: { location: { code: input.locationCode } } },
          include: { stockBalance: { include: { location: true } } },
        });
        if (!allocation || allocation.stockBalance.lotNo !== (input.lotNo ?? "")) throw this.problem(409, "Matching active allocation was not found");
        if (allocation.pickedQty.plus(quantity).gt(allocation.quantity)) throw this.problem(409, "Picked quantity exceeds allocated quantity");
        const newPicked = allocation.pickedQty.plus(quantity);
        await tx.stockAllocation.update({ where: { id: allocation.id }, data: { pickedQty: newPicked, status: newPicked.eq(allocation.quantity) ? "PICKED" : "ACTIVE" } });
        await tx.outboundOrderLine.update({ where: { id: input.outboundLineId }, data: { pickedQty: { increment: quantity } } });
      }
      const lines = await tx.outboundOrderLine.findMany({ where: { outboundOrderId: id } });
      const ready = lines.some((line) => line.allocatedQty.gt(0)) && lines.every((line) => line.pickedQty.gte(line.allocatedQty));
      const updated = await tx.outboundOrder.update({ where: { id }, data: { status: ready ? "READY" : "PICKING", updatedAt: new Date() }, include: { lines: true } });
      await tx.auditLog.create({ data: { id: uuidv7(), actorId, action: ready ? "OUTBOUND_READY" : "OUTBOUND_PICKING", resource: "OutboundOrder", resourceId: id, companyCode: order.companyCode } });
      return updated;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return this.outbound.toView(result);
  }

  async confirmGoodsIssue(id: string, dto: ConfirmGoodsIssueDto, companyCode: string | undefined, actorId: string) {
    this.uniqueLines(dto.lines.map((line) => line.outboundLineId));
    const result = await this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findFirst({ where: { id, ...(companyCode ? { companyCode } : {}) }, include: { lines: true } });
      if (!order) throw this.problem(404, "Outbound order not found");
      if (!["READY", "PARTIALLY_ISSUED"].includes(order.status)) throw this.problem(409, `Goods Issue requires READY or PARTIALLY_ISSUED status, current=${order.status}`);
      const byId = new Map(order.lines.map((line) => [line.id, line]));
      for (const input of dto.lines) {
        const line = byId.get(input.outboundLineId);
        if (!line) throw this.problem(409, "Goods Issue Line does not belong to the OutboundOrder");
        let remaining = new Prisma.Decimal(input.quantity);
        if (remaining.lte(0) || remaining.gt(line.pickedQty.minus(line.issuedQty))) throw this.problem(409, "Issue quantity exceeds picked remainder");
        const allocations = await tx.stockAllocation.findMany({ where: { outboundLineId: line.id }, include: { stockBalance: { include: { location: true } } }, orderBy: { createdAt: "asc" } });
        for (const allocation of allocations) {
          if (remaining.lte(0)) break;
          const issueable = allocation.pickedQty.minus(allocation.issuedQty);
          if (issueable.lte(0)) continue;
          const quantity = Prisma.Decimal.min(remaining, issueable);
          const balance = allocation.stockBalance;
          const changed = await tx.stockBalance.updateMany({ where: { id: balance.id, version: balance.version, onHand: { gte: quantity }, allocated: { gte: quantity } }, data: { onHand: { decrement: quantity }, allocated: { decrement: quantity }, version: { increment: 1 } } });
          if (changed.count !== 1) throw this.problem(409, "Stock changed during Goods Issue; retry with the same Idempotency-Key");
          const newIssued = allocation.issuedQty.plus(quantity);
          await tx.stockAllocation.update({ where: { id: allocation.id }, data: { issuedQty: newIssued, status: newIssued.eq(allocation.quantity) ? "ISSUED" : "PICKED" } });
          const ledgerId = uuidv7();
          await tx.stockLedgerEntry.create({ data: { id: ledgerId, warehouseId: balance.warehouseId, locationId: balance.locationId, itemId: line.itemId, lotNo: balance.lotNo, uom: line.uom, movementType: "ISSUE", quantity: quantity.negated(), balanceAfter: balance.onHand.minus(quantity), referenceType: "SHIPMENT_INSTRUCTION", referenceId: order.shipmentInstructionId, referenceLineId: line.sourceLineId } });
          const payload = this.factory.fromShipmentInstruction({ id: ledgerId, itemId: line.itemId, locationCode: balance.location.code, quantity: quantity.toString(), uom: line.uom, shipmentInstructionNo: order.shipmentInstructionNo, sourceLineId: line.sourceLineId, occurredAt: new Date().toISOString() });
          await this.events.enqueue(WMS_EVENT_TYPES.GOODS_ISSUE_RECORDED, payload, tx);
          remaining = remaining.minus(quantity);
        }
        if (remaining.gt(0)) throw this.problem(409, "Picked allocation was insufficient for Goods Issue");
        await tx.outboundOrderLine.update({ where: { id: line.id }, data: { issuedQty: { increment: new Prisma.Decimal(input.quantity) } } });
      }
      const lines = await tx.outboundOrderLine.findMany({ where: { outboundOrderId: id } });
      const completed = lines.every((line) => line.issuedQty.gte(line.instructedQty));
      const updated = await tx.outboundOrder.update({ where: { id }, data: { status: completed ? "ISSUED" : "PARTIALLY_ISSUED", updatedAt: new Date() }, include: { lines: true } });
      await tx.auditLog.create({ data: { id: uuidv7(), actorId, action: completed ? "OUTBOUND_ISSUED" : "OUTBOUND_PARTIALLY_ISSUED", resource: "OutboundOrder", resourceId: id, companyCode: order.companyCode } });
      return updated;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return this.outbound.toView(result);
  }

  private uniqueLines(ids: string[]) { if (new Set(ids).size !== ids.length) throw this.problem(400, "Duplicate Outbound Line in request"); }
  private problem(status: number, detail: string) { return new ProblemException({ type: "https://ax.example/problems/fulfillment", title: "Outbound fulfillment error", status, detail }); }
}
