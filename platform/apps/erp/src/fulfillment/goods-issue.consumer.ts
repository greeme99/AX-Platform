// WMS 출고완료(goods-issue) 소비 — 멱등(Inbox)으로 출하지시·수주 라인 issuedQty와 상태를 갱신한다(Order-to-Cash 이행 루프, ADR-005·016).
import { Injectable, Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../node_modules/.prisma-erp/client';
import type { DomainEventEnvelope, GoodsIssuePayload } from '@ax/event-schema';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class GoodsIssueConsumer {
  private readonly logger = new Logger(GoodsIssueConsumer.name);

  constructor(private readonly prisma: PrismaService) {}

  async consume(event: DomainEventEnvelope<GoodsIssuePayload>): Promise<{ applied: boolean }> {
    const p = event.data;
    if (p.refType !== 'SHIPMENT_INSTRUCTION' || !p.refId) {
      return { applied: false }; // 주문 이행과 무관한 출고
    }

    return this.prisma.$transaction(async (tx) => {
      // 멱등 — 이미 처리한 Event면 무시
      const dup = await tx.inboxEvent.findUnique({ where: { eventId: event.id } });
      if (dup) {
        return { applied: false };
      }
      await tx.inboxEvent.create({ data: { eventId: event.id, type: event.type } });

      const siLine = await tx.shipmentInstructionLine.findUnique({ where: { id: p.refId } });
      if (!siLine) {
        this.logger.warn(`goods-issue refId 매칭 실패 id=${p.refId}`);
        return { applied: false };
      }
      const qty = new Prisma.Decimal(p.quantity);
      await tx.shipmentInstructionLine.update({ where: { id: siLine.id }, data: { issuedQty: { increment: qty } } });
      const soLine = await tx.salesOrderLine.update({ where: { id: siLine.salesOrderLineId }, data: { issuedQty: { increment: qty } } });

      // FI — 출고완료 근거 Billing Due 생성(proposal §2.5). Invoice 발행 시 집계.
      const order = await tx.salesOrder.findUniqueOrThrow({ where: { id: soLine.salesOrderId } });
      await tx.billingDue.create({
        data: {
          id: uuidv7(),
          salesOrderId: soLine.salesOrderId,
          salesOrderLineId: soLine.id,
          itemId: soLine.itemId,
          quantity: qty,
          amount: qty.mul(soLine.unitPrice),
          currency: order.currency,
          sourceEventId: event.id,
        },
      });

      // 출하지시 상태 재계산
      const siLines = await tx.shipmentInstructionLine.findMany({ where: { shipmentInstructionId: siLine.shipmentInstructionId } });
      const siDone = siLines.every((l) => l.issuedQty.gte(l.instructedQty));
      const si = await tx.shipmentInstruction.update({
        where: { id: siLine.shipmentInstructionId },
        data: { status: siDone ? 'COMPLETED' : 'PARTIALLY_ISSUED', updatedAt: new Date() },
      });

      // 수주 상태 재계산 (Back Order 잔량 = quantity - issuedQty)
      const soLines = await tx.salesOrderLine.findMany({ where: { salesOrderId: si.salesOrderId } });
      const soDone = soLines.every((l) => l.issuedQty.gte(l.quantity));
      const soPartial = soLines.some((l) => l.issuedQty.gt(0));
      const soStatus = soDone ? 'ISSUED' : soPartial ? 'PARTIALLY_ISSUED' : null;
      if (soStatus) {
        await tx.salesOrder.update({ where: { id: si.salesOrderId }, data: { status: soStatus, updatedAt: new Date() } });
      }

      this.logger.log(`goods-issue 적용 si=${si.id} soLine=${siLine.salesOrderLineId} qty=${p.quantity}`);
      return { applied: true };
    });
  }
}
