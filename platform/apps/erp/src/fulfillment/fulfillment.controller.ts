// 내부 Event 수신 — 브로커/릴레이가 WMS goods-issue를 전달한다. 멱등은 Event id Inbox로 보장.
// @Public이나 운영은 네트워크 격리·브로커 신원으로 보호한다(후속 강화).
import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import type { DomainEventEnvelope, GoodsIssuePayload } from '@ax/event-schema';
import { Public } from '../auth/public.decorator';
import { GoodsIssueConsumer } from './goods-issue.consumer';

@Controller('internal/events')
export class FulfillmentController {
  constructor(private readonly consumer: GoodsIssueConsumer) {}

  @Public()
  @Post('wms-goods-issue')
  @HttpCode(200)
  wmsGoodsIssue(@Body() event: DomainEventEnvelope<GoodsIssuePayload>) {
    return this.consumer.consume(event);
  }
}
