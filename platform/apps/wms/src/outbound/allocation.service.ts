// 가용재고를 Location 순서로 예약하고 Balance·Line·Allocation을 원자 갱신한다.
import { Injectable } from "@nestjs/common";
import { Prisma } from "../../node_modules/.prisma-wms/client";
import { v7 as uuidv7 } from "uuid";
import { ProblemException } from "../common/problem-details";
import { PrismaService } from "../prisma/prisma.service";
import type { AllocateOutboundDto } from "./dto/allocate-outbound.dto";
import { OutboundService } from "./outbound.service";
import { allocationQuantity, availableQuantity } from "./allocation-policy";

@Injectable()
export class AllocationService {
  constructor(private readonly prisma: PrismaService, private readonly outbound: OutboundService) {}

  async allocate(id: string, dto: AllocateOutboundDto, companyCode: string | undefined, actorId: string) {
    const order = await this.prisma.$transaction(async (tx) => {
      const current = await tx.outboundOrder.findFirst({ where: { id, ...(companyCode ? { companyCode } : {}) }, include: { lines: true } });
      if (!current) throw this.problem(404, "Outbound order not found");
      if (current.status !== "RECEIVED") throw this.problem(409, `Only RECEIVED order can be allocated, current=${current.status}`);
      if (current.lines.some((line) => line.lotPolicy !== "NONE")) {
        throw this.problem(409, "FIFO/FEFO allocation is blocked until the item policy source and expiry key are approved");
      }

      let allAllocated = true;
      for (const line of current.lines) {
        let remaining = line.instructedQty.minus(line.allocatedQty);
        const balances = await tx.stockBalance.findMany({
          where: { itemId: line.itemId, uom: line.uom, lotNo: "", warehouse: { code: current.warehouseCode, companyCode: current.companyCode, status: "ACTIVE" }, location: { status: "AVAILABLE" } },
          include: { location: true }, orderBy: { location: { code: "asc" } },
        });
        for (const balance of balances) {
          if (remaining.lte(0)) break;
          const available = availableQuantity(balance.onHand, balance.allocated, balance.hold);
          if (available.lte(0)) continue;
          const quantity = allocationQuantity(remaining, available);
          const updated = await tx.stockBalance.updateMany({
            where: { id: balance.id, version: balance.version, allocated: balance.allocated },
            data: { allocated: { increment: quantity }, version: { increment: 1 } },
          });
          if (updated.count !== 1) throw this.problem(409, "Stock was changed by another allocation; retry with the same Idempotency-Key");
          await tx.stockAllocation.create({ data: { id: uuidv7(), outboundLineId: line.id, stockBalanceId: balance.id, quantity } });
          await tx.outboundOrderLine.update({ where: { id: line.id }, data: { allocatedQty: { increment: quantity } } });
          remaining = remaining.minus(quantity);
        }
        if (remaining.gt(0)) {
          allAllocated = false;
          if (dto.allowPartial === false) throw this.problem(409, `Insufficient stock for item ${line.itemId}`);
        }
      }

      const status = allAllocated ? "ALLOCATED" : "PARTIALLY_ALLOCATED";
      const updatedOrder = await tx.outboundOrder.update({ where: { id }, data: { status, updatedAt: new Date() }, include: { lines: true } });
      await tx.auditLog.create({ data: { id: uuidv7(), actorId, action: status === "ALLOCATED" ? "OUTBOUND_ALLOCATED" : "OUTBOUND_PARTIALLY_ALLOCATED", resource: "OutboundOrder", resourceId: id, companyCode: current.companyCode } });
      return updatedOrder;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return this.outbound.toView(order);
  }

  private problem(status: number, detail: string) { return new ProblemException({ type: "https://ax.example/problems/allocation", title: "Stock allocation error", status, detail }); }
}
