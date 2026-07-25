// 공통 전역 모듈 — 채번·Event 발행기·Outbox 릴레이를 모든 도메인에 제공한다.
import { Global, Module } from '@nestjs/common';
import { CodeNumberingService } from './code-numbering.service';
import { EventPublisher } from './event-publisher';
import { OutboxRelay } from './outbox-relay';

@Global()
@Module({
  providers: [CodeNumberingService, EventPublisher, OutboxRelay],
  exports: [CodeNumberingService, EventPublisher, OutboxRelay],
})
export class CommonModule {}
