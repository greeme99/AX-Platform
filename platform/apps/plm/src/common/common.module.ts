// PLM 공통 인프라 서비스를 후속 업무 모듈에 제공한다.
import { Module } from "@nestjs/common";
import { AuditService } from "./audit.service";
import { EventPublisher } from "./event-publisher.service";
import { OutboxRelay } from "./outbox-relay.service";

@Module({
  providers: [AuditService, EventPublisher, OutboxRelay],
  exports: [AuditService, EventPublisher, OutboxRelay],
})
export class CommonModule {}
