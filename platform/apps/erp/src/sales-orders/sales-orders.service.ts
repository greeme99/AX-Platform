// 수주 도메인 서비스 — 등록(DRAFT)·확정(→CONFIRMED, 출하지시 발행)·취소. Order-to-Cash 진입(ADR-015·016).
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { ERP_EVENT_TYPES } from '@ax/event-schema';
import type { SalesOrderPayload, ShipmentInstructionPayload } from '@ax/event-schema';
import type { SalesOrder, SalesOrderLine } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CodeNumberingService } from '../common/code-numbering.service';
import { EventPublisher } from '../common/event-publisher';
import { ProblemException } from '../common/problem';
import { AVAILABILITY_PORT } from '../order-promise/availability.port';
import type { AvailabilityPort } from '../order-promise/availability.port';
import { CreateSalesOrderDto } from './dto/create-sales-order.dto';
import { ConfirmSalesOrderDto } from './dto/confirm-sales-order.dto';

type SalesOrderWithLines = SalesOrder & { lines: SalesOrderLine[] };

@Injectable()
export class SalesOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly codes: CodeNumberingService,
    private readonly events: EventPublisher,
    @Inject(AVAILABILITY_PORT) private readonly availability: AvailabilityPort,
  ) {}

  async list(params: { status?: string; page: number; size: number }) {
    const where = params.status ? { status: params.status } : {};
    const [items, total] = await Promise.all([
      this.prisma.salesOrder.findMany({ where, include: { lines: true }, skip: (params.page - 1) * params.size, take: params.size, orderBy: { orderNo: 'desc' } }),
      this.prisma.salesOrder.count({ where }),
    ]);
    return { items, page: params.page, size: params.size, total };
  }

  async get(id: string): Promise<SalesOrderWithLines> {
    const order = await this.prisma.salesOrder.findUnique({ where: { id }, include: { lines: true } });
    if (!order) {
      throw new NotFoundException('수주를 찾을 수 없습니다');
    }
    return order;
  }

  async create(dto: CreateSalesOrderDto): Promise<SalesOrderWithLines> {
    const customer = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
    if (!customer) {
      throw new NotFoundException('고객을 찾을 수 없습니다');
    }
    const orderNo = await this.codes.next('SALES_ORDER');
    return this.prisma.salesOrder.create({
      data: {
        id: uuidv7(),
        orderNo,
        customerId: dto.customerId,
        customerPoNo: dto.customerPoNo ?? null,
        companyCode: dto.companyCode,
        currency: dto.currency ?? customer.currency,
        requestedDeliveryAt: dto.requestedDeliveryAt ? new Date(dto.requestedDeliveryAt) : null,
        lines: {
          create: dto.lines.map((l) => ({
            id: uuidv7(),
            lineNo: l.lineNo,
            itemId: l.itemId,
            quantity: l.quantity,
            uom: l.uom,
            unitPrice: l.unitPrice ?? '0',
            requestedDeliveryAt: l.requestedDeliveryAt ? new Date(l.requestedDeliveryAt) : null,
          })),
        },
      },
      include: { lines: true },
    });
  }

  // 확정 — DRAFT만 허용. 확정 트랜잭션에서 sales-order.confirmed와 shipment-instruction.issued를 원자 발행(Outbox).
  async confirm(id: string, dto: ConfirmSalesOrderDto): Promise<SalesOrderWithLines> {
    const order = await this.get(id);
    if (order.status !== 'DRAFT') {
      throw new ProblemException({ status: 409, title: 'Invalid state', detail: `DRAFT만 확정할 수 있습니다(현재 ${order.status})` });
    }
    const shipAt = dto.requestedShipAt ?? new Date().toISOString();
    // 납기약속(ATP/CTP) — 확정 전 가용성 조회. 약속 수량만 출하지시하고 부족분은 Back Order로 남긴다(proposal §2.2).
    const promised = await this.availability.check(
      dto.warehouseCode,
      order.lines.map((l) => ({ salesOrderLineId: l.id, itemId: l.itemId, requestedQty: l.quantity.toString() })),
      shipAt,
    );
    const promisedMap = new Map(promised.map((p) => [p.salesOrderLineId, p.promisedQty]));
    const siNo = await this.codes.next('SHIPMENT_INSTRUCTION');
    const siId = uuidv7();
    // SI 라인 id를 먼저 만들어 영속화·Event에 동일하게 사용한다(WMS goods-issue refId 상관 키).
    const siLines = order.lines
      .map((l) => ({ id: uuidv7(), salesOrderLineId: l.id, itemId: l.itemId, quantity: promisedMap.get(l.id) ?? l.quantity.toString(), uom: l.uom }))
      .filter((sl) => Number(sl.quantity) > 0);

    return this.prisma.$transaction(async (tx) => {
      const confirmed = await tx.salesOrder.update({
        where: { id },
        data: {
          status: 'CONFIRMED',
          orderedAt: new Date(),
          updatedAt: new Date(),
          lines: { updateMany: order.lines.map((l) => ({ where: { id: l.id }, data: { shipInstructedQty: promisedMap.get(l.id) ?? l.quantity.toString() } })) },
        },
        include: { lines: true },
      });

      // 출하지시 ERP 원본 영속화(fulfillment 모듈, ADR-016).
      await tx.shipmentInstruction.create({
        data: {
          id: siId,
          instructionNo: siNo,
          salesOrderId: confirmed.id,
          warehouseCode: dto.warehouseCode,
          requestedShipAt: new Date(shipAt),
          lines: {
            create: siLines.map((sl) => ({
              id: sl.id,
              salesOrderLineId: sl.salesOrderLineId,
              itemId: sl.itemId,
              instructedQty: sl.quantity,
              uom: sl.uom,
            })),
          },
        },
      });

      await this.events.enqueue<SalesOrderPayload>(tx, ERP_EVENT_TYPES.SALES_ORDER_CONFIRMED, this.toPayload(confirmed, 'CONFIRMED'));

      const shipment: ShipmentInstructionPayload = {
        shipmentInstructionId: siId,
        shipmentInstructionNo: siNo,
        version: 1,
        companyCode: confirmed.companyCode,
        warehouseCode: dto.warehouseCode,
        salesOrderId: confirmed.id,
        requestedShipAt: shipAt,
        lines: siLines.map((sl) => ({
          lineId: sl.id,
          salesOrderLineId: sl.salesOrderLineId,
          itemId: sl.itemId,
          quantity: sl.quantity,
          uom: sl.uom,
        })),
      };
      await this.events.enqueue<ShipmentInstructionPayload>(tx, ERP_EVENT_TYPES.SHIPMENT_INSTRUCTION_ISSUED, shipment);

      return confirmed;
    });
  }

  // 취소 — DRAFT만 직접 취소. 확정 후에는 보상 흐름 필요(V2, proposal §2.3).
  async cancel(id: string): Promise<SalesOrderWithLines> {
    const order = await this.get(id);
    if (order.status !== 'DRAFT') {
      throw new ProblemException({ status: 409, title: 'Invalid state', detail: `확정 후 취소는 보상 흐름이 필요합니다(현재 ${order.status})` });
    }
    return this.prisma.$transaction(async (tx) => {
      const cancelled = await tx.salesOrder.update({
        where: { id },
        data: { status: 'CANCELLED', updatedAt: new Date() },
        include: { lines: true },
      });
      await this.events.enqueue<SalesOrderPayload>(tx, ERP_EVENT_TYPES.SALES_ORDER_CANCELLED, this.toPayload(cancelled, 'CANCELLED'));
      return cancelled;
    });
  }

  private toPayload(o: SalesOrderWithLines, status: 'CONFIRMED' | 'CANCELLED'): SalesOrderPayload {
    return {
      id: o.id,
      orderNo: o.orderNo,
      customerId: o.customerId,
      companyCode: o.companyCode,
      currency: o.currency,
      status,
      orderedAt: (o.orderedAt ?? o.createdAt).toISOString(),
      lines: o.lines.map((l) => ({
        lineId: l.id,
        itemId: l.itemId,
        quantity: l.quantity.toString(),
        uom: l.uom,
        unitPrice: l.unitPrice.toString(),
      })),
    };
  }
}
