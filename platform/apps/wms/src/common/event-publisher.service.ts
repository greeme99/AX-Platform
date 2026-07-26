// 승인된 WMS Event만 도메인 트랜잭션 안에서 Outbox에 적재한다.
import { type DomainEventEnvelope, type WmsEventType } from "@ax/event-schema";
import { Injectable } from "@nestjs/common";
import { Prisma, type Outbox } from "../../node_modules/.prisma-wms/client";
import { v7 as uuidv7 } from "uuid";
import { PrismaService } from "../prisma/prisma.service";

type OutboxClient = Prisma.TransactionClient | PrismaService;

@Injectable()
export class EventPublisher {
  constructor(private readonly prisma: PrismaService) {}

  async enqueue<T extends object>(type: WmsEventType, data: T, tx: OutboxClient = this.prisma): Promise<Outbox> {
    const event: DomainEventEnvelope<T> = {
      specversion: "1.0",
      id: uuidv7(),
      source: "/domains/wms",
      type,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data,
    };
    return tx.outbox.create({
      data: {
        id: event.id,
        type: event.type,
        source: event.source,
        time: new Date(event.time),
        payload: event as unknown as Prisma.InputJsonValue,
      },
    });
  }
}
