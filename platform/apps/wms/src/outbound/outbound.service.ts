// OutboundOrder 실행 Projection 조회를 회사 경계 안에서 제공한다.
import { Injectable } from "@nestjs/common";
import type { OutboundOrder, OutboundOrderLine, Prisma } from "../../node_modules/.prisma-wms/client";
import { PrismaService } from "../prisma/prisma.service";
import { ProblemException } from "../common/problem-details";
import type { ListOutboundOrdersQuery } from "./dto/list-outbound-orders.query";
import type { OutboundOrderView } from "./outbound.types";
import type { OutboundStatus } from "./shipment-instruction-policy";

export type OutboundWithLines = OutboundOrder & { lines: OutboundOrderLine[] };

@Injectable()
export class OutboundService {
  constructor(private readonly prisma: PrismaService) {}

  async list(companyCode: string | undefined, query: ListOutboundOrdersQuery): Promise<OutboundOrderView[]> {
    const where: Prisma.OutboundOrderWhereInput = {
      ...(companyCode ? { companyCode } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.shipmentInstructionNo ? { shipmentInstructionNo: { contains: query.shipmentInstructionNo } } : {}),
    };
    const orders = await this.prisma.outboundOrder.findMany({
      where,
      include: { lines: true },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    return orders.map((order) => this.toView(order));
  }

  async get(id: string, companyCode?: string): Promise<OutboundOrderView> {
    const order = await this.prisma.outboundOrder.findFirst({
      where: { id, ...(companyCode ? { companyCode } : {}) },
      include: { lines: true },
    });
    if (!order) throw new ProblemException({ type: "https://ax.example/problems/outbound-not-found", title: "Outbound order not found", status: 404 });
    return this.toView(order);
  }

  toView(order: OutboundWithLines): OutboundOrderView {
    return {
      id: order.id,
      shipmentInstructionId: order.shipmentInstructionId,
      shipmentInstructionNo: order.shipmentInstructionNo,
      version: order.sourceVersion,
      warehouseCode: order.warehouseCode,
      requestedShipAt: order.requestedShipAt.toISOString(),
      status: order.status as OutboundStatus,
      lines: order.lines.map((line) => ({
        lineId: line.id,
        itemId: line.itemId,
        instructedQty: line.instructedQty.toString(),
        allocatedQty: line.allocatedQty.toString(),
        pickedQty: line.pickedQty.toString(),
        issuedQty: line.issuedQty.toString(),
        uom: line.uom,
        lotPolicy: line.lotPolicy,
      })),
    };
  }
}
