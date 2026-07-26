// 입고 Draft와 확정을 관리하고 Ledger·Balance·Outbox를 한 트랜잭션에 기록한다.
import { WMS_EVENT_TYPES, type GoodsReceiptPayload } from "@ax/event-schema";
import { Injectable } from "@nestjs/common";
import { Prisma } from "../../node_modules/.prisma-wms/client";
import { v7 as uuidv7 } from "uuid";
import { EventPublisher } from "../common/event-publisher.service";
import { ProblemException } from "../common/problem-details";
import { PrismaService } from "../prisma/prisma.service";
import type { CreateGoodsReceiptDto } from "./dto/goods-receipt.dto";

@Injectable()
export class GoodsReceiptService {
  constructor(private readonly prisma: PrismaService, private readonly events: EventPublisher) {}

  async create(dto: CreateGoodsReceiptDto, companyCode: string | undefined, actorId: string) {
    const warehouse = await this.prisma.warehouse.findFirst({ where: { code: dto.warehouseCode, ...(companyCode ? { companyCode } : {}), status: "ACTIVE" } });
    if (!warehouse) throw this.problem(404, "Warehouse not found");
    const locations = await this.prisma.location.findMany({ where: { warehouseId: warehouse.id, code: { in: dto.lines.map((l) => l.locationCode) }, status: "AVAILABLE" } });
    const byCode = new Map(locations.map((l) => [l.code, l]));
    if (dto.lines.some((line) => !byCode.has(line.locationCode))) throw this.problem(409, "Receipt location is missing or unavailable");
    if (dto.lines.some((line) => new Prisma.Decimal(line.quantity).lte(0))) throw this.problem(400, "Receipt quantity must be positive");
    await this.assertActiveItems(this.prisma, dto.lines, warehouse.companyCode);

    return this.prisma.$transaction(async (tx) => {
      const receipt = await tx.goodsReceipt.create({
        data: {
          id: uuidv7(), receiptNo: `GR-${Date.now()}-${uuidv7().slice(0, 8)}`, warehouseId: warehouse.id,
          companyCode: warehouse.companyCode, referenceType: dto.referenceType, referenceNo: dto.referenceNo,
          lines: { create: dto.lines.map((line) => ({ id: line.lineId, locationId: byCode.get(line.locationCode)!.id, itemId: line.itemId, quantity: new Prisma.Decimal(line.quantity), uom: line.uom, lotNo: line.lotNo ?? "" })) },
        }, include: { warehouse: true, lines: { include: { location: true } } },
      });
      await tx.auditLog.create({ data: { id: uuidv7(), actorId, action: "GOODS_RECEIPT_CREATED", resource: "GoodsReceipt", resourceId: receipt.id, companyCode: warehouse.companyCode } });
      return this.view(receipt);
    });
  }

  async get(id: string, companyCode?: string) {
    const receipt = await this.prisma.goodsReceipt.findFirst({ where: { id, ...(companyCode ? { companyCode } : {}) }, include: { warehouse: true, lines: { include: { location: true } } } });
    if (!receipt) throw this.problem(404, "Goods receipt not found");
    return this.view(receipt);
  }

  async confirm(id: string, companyCode: string | undefined, actorId: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      const receipt = await tx.goodsReceipt.findFirst({ where: { id, ...(companyCode ? { companyCode } : {}) }, include: { warehouse: true, lines: { include: { location: true } } } });
      if (!receipt) throw this.problem(404, "Goods receipt not found");
      if (receipt.status !== "DRAFT") throw this.problem(409, `Only DRAFT receipt can be confirmed, current=${receipt.status}`);
      await this.assertActiveItems(tx, receipt.lines, receipt.companyCode);

      for (const line of receipt.lines) {
        const balance = await tx.stockBalance.upsert({
          where: { warehouseId_locationId_itemId_lotNo_uom: { warehouseId: receipt.warehouseId, locationId: line.locationId, itemId: line.itemId, lotNo: line.lotNo, uom: line.uom } },
          create: { id: uuidv7(), warehouseId: receipt.warehouseId, locationId: line.locationId, itemId: line.itemId, lotNo: line.lotNo, uom: line.uom, onHand: line.quantity },
          update: { onHand: { increment: line.quantity }, version: { increment: 1 } },
        });
        const ledgerId = uuidv7();
        await tx.stockLedgerEntry.create({ data: { id: ledgerId, warehouseId: receipt.warehouseId, locationId: line.locationId, itemId: line.itemId, lotNo: line.lotNo, uom: line.uom, movementType: "RECEIPT", quantity: line.quantity, balanceAfter: balance.onHand, referenceType: receipt.referenceType, referenceId: receipt.id, referenceLineId: line.id } });
        const payload: GoodsReceiptPayload = { id: ledgerId, itemId: line.itemId, locationCode: line.location.code, quantity: line.quantity.toString(), uom: line.uom, refDoc: receipt.receiptNo, occurredAt: new Date().toISOString() };
        await this.events.enqueue(WMS_EVENT_TYPES.GOODS_RECEIPT_RECORDED, payload, tx);
      }
      const confirmed = await tx.goodsReceipt.update({ where: { id }, data: { status: "CONFIRMED", confirmedAt: new Date() }, include: { warehouse: true, lines: { include: { location: true } } } });
      await tx.auditLog.create({ data: { id: uuidv7(), actorId, action: "GOODS_RECEIPT_CONFIRMED", resource: "GoodsReceipt", resourceId: id, companyCode: receipt.companyCode, detail: { lineCount: receipt.lines.length } } });
      return confirmed;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return this.view(result);
  }

  private view(receipt: any) {
    return { id: receipt.id, receiptNo: receipt.receiptNo, warehouseCode: receipt.warehouse.code, referenceType: receipt.referenceType, referenceNo: receipt.referenceNo, status: receipt.status, createdAt: receipt.createdAt.toISOString(), confirmedAt: receipt.confirmedAt?.toISOString(), lines: receipt.lines.map((l: any) => ({ lineId: l.id, itemId: l.itemId, locationCode: l.location.code, quantity: l.quantity.toString(), uom: l.uom, lotNo: l.lotNo || undefined })) };
  }
  private async assertActiveItems(client: Prisma.TransactionClient | PrismaService, lines: Array<{ itemId: string; uom: string }>, companyCode: string) {
    const ids = [...new Set(lines.map((line) => line.itemId))];
    const items = await client.itemReference.findMany({ where: { itemId: { in: ids } } });
    const byId = new Map(items.map((item) => [item.itemId, item]));
    for (const line of lines) {
      const item = byId.get(line.itemId);
      if (!item || item.companyCode !== companyCode || item.status !== "ACTIVE") throw this.problem(409, `Item ${line.itemId} is not ACTIVE in the WMS MDM projection`);
      if (item.baseUom !== line.uom) throw this.problem(409, `Item ${line.itemId} requires base UOM ${item.baseUom}`);
    }
  }
  private problem(status: number, detail: string) { return new ProblemException({ type: "https://ax.example/problems/goods-receipt", title: "Goods receipt error", status, detail }); }
}
