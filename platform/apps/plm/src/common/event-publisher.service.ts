// G0 승인 목록의 PLM Event만 도메인 트랜잭션 안에서 Outbox에 적재한다.
import { Injectable } from "@nestjs/common";
import { PLM_EVENT_TYPES } from "@ax/event-schema";
import { v7 as uuidv7 } from "uuid";
import { Prisma, type Outbox } from "../../node_modules/.prisma-plm/client";
import { PrismaService } from "../prisma/prisma.service";

type PlmEventType = (typeof PLM_EVENT_TYPES)[keyof typeof PLM_EVENT_TYPES];

type OutboxClient = Prisma.TransactionClient | PrismaService;

interface DomainEventEnvelope<T extends object> {
  specversion: "1.0";
  id: string;
  source: "/domains/plm";
  type: PlmEventType;
  time: string;
  datacontenttype: "application/json";
  data: T;
}

@Injectable()
export class EventPublisher {
  constructor(private readonly prisma: PrismaService) {}

  async enqueue<T extends object>(type: PlmEventType, data: T, tx: OutboxClient = this.prisma): Promise<Outbox> {
    const event: DomainEventEnvelope<T> = {
      specversion: "1.0",
      id: uuidv7(),
      source: "/domains/plm",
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
