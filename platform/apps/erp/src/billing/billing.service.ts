// 청구(FI) 서비스 — PENDING Billing Due를 수주 라인별로 집계해 Invoice를 발행한다(proposal §2.5). AR·매출인식은 후속.
import { Injectable, NotFoundException } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../node_modules/.prisma-erp/client';
import { ERP_EVENT_TYPES } from '@ax/event-schema';
import type { InvoicePayload } from '@ax/event-schema';
import type { Invoice, InvoiceLine } from '../../node_modules/.prisma-erp/client';
import { PrismaService } from '../prisma/prisma.service';
import { CodeNumberingService } from '../common/code-numbering.service';
import { EventPublisher } from '../common/event-publisher';
import { ProblemException } from '../common/problem';

type InvoiceWithLines = Invoice & { lines: InvoiceLine[] };

@Injectable()
export class BillingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly codes: CodeNumberingService,
    private readonly events: EventPublisher,
  ) {}

  async get(id: string): Promise<InvoiceWithLines> {
    const invoice = await this.prisma.invoice.findUnique({ where: { id }, include: { lines: true } });
    if (!invoice) {
      throw new NotFoundException('Invoice를 찾을 수 없습니다');
    }
    return invoice;
  }

  async issueInvoice(salesOrderId: string): Promise<InvoiceWithLines> {
    const order = await this.prisma.salesOrder.findUnique({ where: { id: salesOrderId } });
    if (!order) {
      throw new NotFoundException('수주를 찾을 수 없습니다');
    }
    const dues = await this.prisma.billingDue.findMany({ where: { salesOrderId, status: 'PENDING' } });
    if (dues.length === 0) {
      throw new ProblemException({ status: 409, title: 'No billing due', detail: '청구할 출고 근거(Billing Due)가 없습니다' });
    }

    // 수주 라인별 집계
    const byLine = new Map<string, { itemId: string; quantity: Prisma.Decimal; amount: Prisma.Decimal }>();
    for (const d of dues) {
      const cur = byLine.get(d.salesOrderLineId) ?? { itemId: d.itemId, quantity: new Prisma.Decimal(0), amount: new Prisma.Decimal(0) };
      cur.quantity = cur.quantity.add(d.quantity);
      cur.amount = cur.amount.add(d.amount);
      byLine.set(d.salesOrderLineId, cur);
    }
    const total = dues.reduce((s, d) => s.add(d.amount), new Prisma.Decimal(0));
    const invoiceNo = await this.codes.next('INVOICE');
    const invoiceId = uuidv7();
    const lineData = [...byLine.entries()].map(([salesOrderLineId, v]) => ({
      id: uuidv7(),
      salesOrderLineId,
      itemId: v.itemId,
      quantity: v.quantity,
      amount: v.amount,
    }));

    return this.prisma.$transaction(async (tx) => {
      const invoice = await tx.invoice.create({
        data: {
          id: invoiceId,
          invoiceNo,
          salesOrderId,
          customerId: order.customerId,
          companyCode: order.companyCode,
          currency: order.currency,
          totalAmount: total,
          issuedAt: new Date(),
          lines: { create: lineData },
        },
        include: { lines: true },
      });
      await tx.billingDue.updateMany({ where: { id: { in: dues.map((d) => d.id) } }, data: { status: 'BILLED', invoiceId } });

      // FI — 미수금(AR) open item + 매출인식(단순 전액). 결제조건 기반 만기·인식 기준은 후속.
      const dueDate = new Date(invoice.issuedAt);
      dueDate.setDate(dueDate.getDate() + 30);
      await tx.arEntry.create({ data: { id: uuidv7(), invoiceId, customerId: order.customerId, amount: total, currency: order.currency, dueDate } });
      await tx.revenueRecognition.create({ data: { id: uuidv7(), invoiceId, amount: total, currency: order.currency, recognizedAt: invoice.issuedAt } });

      await this.events.enqueue<InvoicePayload>(tx, ERP_EVENT_TYPES.INVOICE_ISSUED, this.toPayload(invoice));
      return invoice;
    });
  }

  private toPayload(inv: InvoiceWithLines): InvoicePayload {
    return {
      id: inv.id,
      invoiceNo: inv.invoiceNo,
      salesOrderId: inv.salesOrderId,
      customerId: inv.customerId,
      companyCode: inv.companyCode,
      currency: inv.currency,
      totalAmount: inv.totalAmount.toString(),
      issuedAt: inv.issuedAt.toISOString(),
      lines: inv.lines.map((l) => ({
        lineId: l.id,
        salesOrderLineId: l.salesOrderLineId,
        itemId: l.itemId,
        quantity: l.quantity.toString(),
        amount: l.amount.toString(),
      })),
    };
  }
}
