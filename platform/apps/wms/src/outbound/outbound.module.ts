// ERP 출하지시 소비와 Outbound 조회를 하나의 WMS Bounded Context 모듈로 묶는다.
import { Module } from "@nestjs/common";
import { OutboundController } from "./outbound.controller";
import { OutboundService } from "./outbound.service";
import { ShipmentInstructionConsumer } from "./shipment-instruction.consumer";
import { ShipmentInstructionEventsController } from "./shipment-instruction-events.controller";
import { GoodsIssueEventFactory } from "./goods-issue-event.factory";
import { AllocationService } from "./allocation.service";
import { FulfillmentService } from "./fulfillment.service";
import { CommonModule } from "../common/common.module";

@Module({
  imports: [CommonModule],
  controllers: [OutboundController, ShipmentInstructionEventsController],
  providers: [OutboundService, ShipmentInstructionConsumer, GoodsIssueEventFactory, AllocationService, FulfillmentService],
  exports: [ShipmentInstructionConsumer, GoodsIssueEventFactory],
})
export class OutboundModule {}
