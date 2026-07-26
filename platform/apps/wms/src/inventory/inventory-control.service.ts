// 재고실사 Snapshot과 승인 조정을 Balance·Ledger·Outbox에 원자 반영한다.
import { WMS_EVENT_TYPES, type StockAdjustedPayload } from "@ax/event-schema";
import { Injectable } from "@nestjs/common";
import { Prisma } from "../../node_modules/.prisma-wms/client";
import { v7 as uuidv7 } from "uuid";
import { EventPublisher } from "../common/event-publisher.service";
import { ProblemException } from "../common/problem-details";
import { PrismaService } from "../prisma/prisma.service";
import type { CreateCycleCountDto, CreateStockAdjustmentDto } from "./dto/inventory-control.dto";

@Injectable()
export class InventoryControlService {
  constructor(private readonly prisma: PrismaService, private readonly events: EventPublisher) {}

  async createCycleCount(dto: CreateCycleCountDto, companyCode: string | undefined, actorId: string) {
    this.assertUniqueLines(dto.lines);
    return this.prisma.$transaction(async (tx) => {
      const location = await tx.location.findFirst({
        where: { code: dto.locationCode, warehouse: { code: dto.warehouseCode, ...(companyCode ? { companyCode } : {}), status: "ACTIVE" } },
        include: { warehouse: true },
      });
      if (!location) throw this.problem(404, "Warehouse or Location not found");
      await this.assertActiveItems(tx, dto.lines, location.warehouse.companyCode);

      const itemIds = [...new Set(dto.lines.map((line) => line.itemId))];
      const balances = await tx.stockBalance.findMany({ where: { warehouseId: location.warehouseId, locationId: location.id, itemId: { in: itemIds } } });
      const balanceByKey = new Map(balances.map((balance) => [this.key(balance.itemId, balance.lotNo, balance.uom), balance]));
      const cycleCount = await tx.cycleCount.create({
        data: {
          id: uuidv7(), countNo: `CC-${Date.now()}-${uuidv7().slice(0, 8)}`, warehouseId: location.warehouseId, locationId: location.id,
          companyCode: location.warehouse.companyCode, countedAt: new Date(dto.countedAt), createdBy: actorId,
          lines: { create: dto.lines.map((line) => {
            const countedQty = new Prisma.Decimal(line.countedQty);
            if (countedQty.lt(0)) throw this.problem(400, "Counted quantity cannot be negative");
            const balance = balanceByKey.get(this.key(line.itemId, line.lotNo ?? "", line.uom));
            return { id: uuidv7(), itemId: line.itemId, lotNo: line.lotNo ?? "", uom: line.uom, systemQty: balance?.onHand ?? new Prisma.Decimal(0), countedQty };
          }) },
        },
        include: { warehouse: true, location: true, lines: true },
      });
      await tx.auditLog.create({ data: { id: uuidv7(), actorId, action: "CYCLE_COUNT_RECORDED", resource: "CycleCount", resourceId: cycleCount.id, companyCode: cycleCount.companyCode, detail: { lineCount: cycleCount.lines.length } } });
      return this.cycleCountView(cycleCount);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async approveCycleCount(id: string, companyCode: string | undefined, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const cycleCount = await tx.cycleCount.findFirst({
        where: { id, ...(companyCode ? { companyCode } : {}) },
        include: { warehouse: true, location: true, lines: true },
      });
      if (!cycleCount) throw this.problem(404, "Cycle Count not found");
      if (cycleCount.status !== "COUNTED") throw this.problem(409, `Only COUNTED can be approved, current=${cycleCount.status}`);
      let adjustmentCount = 0;

      for (const line of cycleCount.lines) {
        const balance = await tx.stockBalance.findUnique({
          where: { warehouseId_locationId_itemId_lotNo_uom: { warehouseId: cycleCount.warehouseId, locationId: cycleCount.locationId, itemId: line.itemId, lotNo: line.lotNo, uom: line.uom } },
        });
        if (balance && !balance.onHand.eq(line.systemQty)) throw this.problem(409, "Stock changed after counting; create a new Cycle Count");
        if (!balance && !line.systemQty.eq(0)) throw this.problem(409, "Counted stock dimension no longer exists");
        if (balance && line.countedQty.lt(balance.allocated.plus(balance.hold))) throw this.problem(409, "Counted quantity cannot be below allocated plus hold quantity");
        const delta = line.countedQty.minus(line.systemQty);
        if (delta.eq(0)) continue;

        if (balance) {
          const changed = await tx.stockBalance.updateMany({
            where: { id: balance.id, version: balance.version, onHand: line.systemQty },
            data: { onHand: line.countedQty, version: { increment: 1 } },
          });
          if (changed.count !== 1) throw this.problem(409, "Stock changed while posting the Cycle Count");
        } else {
          await tx.stockBalance.create({ data: { id: uuidv7(), warehouseId: cycleCount.warehouseId, locationId: cycleCount.locationId, itemId: line.itemId, lotNo: line.lotNo, uom: line.uom, onHand: line.countedQty } });
        }
        await this.recordAdjustment(tx, {
          warehouseId: cycleCount.warehouseId, locationId: cycleCount.locationId, locationCode: cycleCount.location.code,
          itemId: line.itemId, lotNo: line.lotNo, uom: line.uom, qtyBefore: line.systemQty, qtyAfter: line.countedQty,
          delta, reason: `Cycle Count ${cycleCount.countNo}`, cycleCountId: cycleCount.id, referenceLineId: line.id, actorId,
        });
        adjustmentCount += 1;
      }

      const postedAt = new Date();
      const posted = await tx.cycleCount.update({
        where: { id }, data: { status: "POSTED", approvedBy: actorId, approvedAt: postedAt, postedAt },
        include: { warehouse: true, location: true, lines: true },
      });
      await tx.auditLog.create({ data: { id: uuidv7(), actorId, action: "CYCLE_COUNT_POSTED", resource: "CycleCount", resourceId: id, companyCode: cycleCount.companyCode, detail: { adjustmentCount } } });
      return this.cycleCountView(posted);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async createAdjustment(dto: CreateStockAdjustmentDto, companyCode: string | undefined, actorId: string) {
    const delta = new Prisma.Decimal(dto.delta);
    if (delta.eq(0)) throw this.problem(400, "Adjustment delta cannot be zero");
    return this.prisma.$transaction(async (tx) => {
      const location = await tx.location.findFirst({
        where: { code: dto.locationCode, warehouse: { code: dto.warehouseCode, ...(companyCode ? { companyCode } : {}), status: "ACTIVE" } },
        include: { warehouse: true },
      });
      if (!location) throw this.problem(404, "Warehouse or Location not found");
      await this.assertActiveItems(tx, [dto], location.warehouse.companyCode);
      const balance = await tx.stockBalance.findUnique({
        where: { warehouseId_locationId_itemId_lotNo_uom: { warehouseId: location.warehouseId, locationId: location.id, itemId: dto.itemId, lotNo: dto.lotNo ?? "", uom: dto.uom } },
      });
      if (!balance) throw this.problem(404, "Stock Balance not found; use Cycle Count to establish a new stock dimension");
      const qtyAfter = balance.onHand.plus(delta);
      if (qtyAfter.lt(0)) throw this.problem(409, "Adjustment would create negative stock");
      if (qtyAfter.lt(balance.allocated.plus(balance.hold))) throw this.problem(409, "Adjustment cannot reduce stock below allocated plus hold quantity");
      const changed = await tx.stockBalance.updateMany({ where: { id: balance.id, version: balance.version }, data: { onHand: qtyAfter, version: { increment: 1 } } });
      if (changed.count !== 1) throw this.problem(409, "Stock changed during Adjustment; retry with the same Idempotency-Key");
      const adjustment = await this.recordAdjustment(tx, {
        warehouseId: location.warehouseId, locationId: location.id, locationCode: location.code, itemId: dto.itemId,
        lotNo: dto.lotNo ?? "", uom: dto.uom, qtyBefore: balance.onHand, qtyAfter, delta, reason: dto.reason, actorId,
      });
      await tx.auditLog.create({ data: { id: uuidv7(), actorId, action: "STOCK_ADJUSTED", resource: "StockAdjustment", resourceId: adjustment.id, companyCode: location.warehouse.companyCode, detail: { delta: delta.toString(), reason: dto.reason } } });
      return this.adjustmentView(adjustment, dto.warehouseCode, dto.locationCode);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  private async recordAdjustment(tx: Prisma.TransactionClient, input: {
    warehouseId: string; locationId: string; locationCode: string; itemId: string; lotNo: string; uom: string;
    qtyBefore: Prisma.Decimal; qtyAfter: Prisma.Decimal; delta: Prisma.Decimal; reason: string; actorId: string;
    cycleCountId?: string; referenceLineId?: string;
  }) {
    const adjustment = await tx.stockAdjustment.create({ data: {
      id: uuidv7(), warehouseId: input.warehouseId, locationId: input.locationId, itemId: input.itemId, lotNo: input.lotNo,
      uom: input.uom, delta: input.delta, qtyBefore: input.qtyBefore, qtyAfter: input.qtyAfter, reason: input.reason,
      cycleCountId: input.cycleCountId, approvedBy: input.actorId,
    } });
    await tx.stockLedgerEntry.create({ data: {
      id: uuidv7(), warehouseId: input.warehouseId, locationId: input.locationId, itemId: input.itemId, lotNo: input.lotNo,
      uom: input.uom, movementType: "ADJUSTMENT", quantity: input.delta, balanceAfter: input.qtyAfter,
      referenceType: input.cycleCountId ? "CYCLE_COUNT" : "MANUAL_ADJUSTMENT", referenceId: input.cycleCountId ?? adjustment.id,
      referenceLineId: input.referenceLineId,
    } });
    const payload: StockAdjustedPayload = {
      itemId: input.itemId, locationCode: input.locationCode, qtyBefore: input.qtyBefore.toString(), qtyAfter: input.qtyAfter.toString(),
      delta: input.delta.toString(), reason: input.reason, occurredAt: adjustment.postedAt.toISOString(),
    };
    await this.events.enqueue(WMS_EVENT_TYPES.STOCK_ADJUSTED, payload, tx);
    return adjustment;
  }

  private async assertActiveItems(client: Prisma.TransactionClient, lines: Array<{ itemId: string; uom: string }>, companyCode: string) {
    const ids = [...new Set(lines.map((line) => line.itemId))];
    const items = await client.itemReference.findMany({ where: { itemId: { in: ids } } });
    const byId = new Map(items.map((item) => [item.itemId, item]));
    for (const line of lines) {
      const item = byId.get(line.itemId);
      if (!item || item.companyCode !== companyCode || item.status !== "ACTIVE") throw this.problem(409, `Item ${line.itemId} is not ACTIVE in the WMS MDM projection`);
      if (item.baseUom !== line.uom) throw this.problem(409, `Item ${line.itemId} requires base UOM ${item.baseUom}`);
    }
  }

  private assertUniqueLines(lines: Array<{ itemId: string; lotNo?: string; uom: string }>) {
    const keys = lines.map((line) => this.key(line.itemId, line.lotNo ?? "", line.uom));
    if (new Set(keys).size !== keys.length) throw this.problem(400, "Duplicate stock dimension in Cycle Count");
  }
  private key(itemId: string, lotNo: string, uom: string) { return `${itemId}:${lotNo}:${uom}`; }
  private cycleCountView(value: any) { return { id: value.id, countNo: value.countNo, warehouseCode: value.warehouse.code, locationCode: value.location.code, status: value.status, countedAt: value.countedAt.toISOString(), approvedBy: value.approvedBy, approvedAt: value.approvedAt?.toISOString(), postedAt: value.postedAt?.toISOString(), lines: value.lines.map((line: any) => ({ id: line.id, itemId: line.itemId, lotNo: line.lotNo || undefined, uom: line.uom, systemQty: line.systemQty.toString(), countedQty: line.countedQty.toString(), delta: line.countedQty.minus(line.systemQty).toString() })) }; }
  private adjustmentView(value: any, warehouseCode: string, locationCode: string) { return { id: value.id, warehouseCode, locationCode, itemId: value.itemId, lotNo: value.lotNo || undefined, uom: value.uom, delta: value.delta.toString(), qtyBefore: value.qtyBefore.toString(), qtyAfter: value.qtyAfter.toString(), reason: value.reason, approvedBy: value.approvedBy, postedAt: value.postedAt.toISOString() }; }
  private problem(status: number, detail: string) { return new ProblemException({ type: "https://ax.example/problems/inventory-control", title: "Inventory control error", status, detail }); }
}
