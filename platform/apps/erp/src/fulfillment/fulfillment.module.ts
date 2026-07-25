// 이행(fulfillment) 모듈 — 출하지시 발행·WMS 결과 소비.
import { Module } from '@nestjs/common';
import { FulfillmentController } from './fulfillment.controller';
import { GoodsIssueConsumer } from './goods-issue.consumer';

@Module({
  controllers: [FulfillmentController],
  providers: [GoodsIssueConsumer],
  exports: [GoodsIssueConsumer],
})
export class FulfillmentModule {}
