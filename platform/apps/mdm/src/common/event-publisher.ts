// 도메인 Event 발행기 — 도메인 트랜잭션과 원자적으로 Outbox에 적재한다(ADR-005 at-least-once). 실제 브로커 발행은 OutboxRelay가 수행한다.
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../node_modules/.prisma-mdm/client';
import type { DomainEventEnvelope } from '@ax/event-schema';

@Injectable()
export class EventPublisher {
  // 반드시 도메인 쓰기와 같은 트랜잭션(tx)에서 호출한다 — 쓰기 커밋과 Event 적재가 원자적이어야 유실·이중이 없다.
  // 반환값은 적재된 Event id다. 호출자가 무시해도 되며, 위임 응답(ADR-023 §3.1)처럼 id가 필요한 경로가 쓴다.
  async enqueue<T>(tx: Prisma.TransactionClient, type: string, data: T): Promise<string> {
    const envelope: DomainEventEnvelope<T> = {
      specversion: '1.0',
      id: uuidv7(),
      source: '/domains/mdm',
      type,
      time: new Date().toISOString(),
      datacontenttype: 'application/json',
      data,
    };
    await tx.outbox.create({
      data: {
        id: envelope.id,
        type: envelope.type,
        source: envelope.source,
        time: new Date(envelope.time),
        payload: envelope as unknown as Prisma.InputJsonValue,
      },
    });
    return envelope.id;
  }
}
