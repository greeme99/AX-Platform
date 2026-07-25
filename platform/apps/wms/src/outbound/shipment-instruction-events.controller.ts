// Broker/Relay가 ERP 출하지시 CloudEvent를 전달하는 OIDC 보호 내부 Endpoint다.
import type { ShipmentInstructionCancelledEvent, ShipmentInstructionIssuedEvent } from "@ax/event-schema";
import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import { RequireRole } from "../auth/require-role.decorator";
import { ShipmentInstructionConsumer } from "./shipment-instruction.consumer";

@Controller("internal/events")
@RequireRole("operator")
export class ShipmentInstructionEventsController {
  constructor(private readonly consumer: ShipmentInstructionConsumer) {}

  @Post("erp-shipment-instruction-issued")
  @HttpCode(200)
  issued(@Body() event: ShipmentInstructionIssuedEvent) {
    return this.consumer.handleIssued(event);
  }

  @Post("erp-shipment-instruction-cancelled")
  @HttpCode(200)
  cancelled(@Body() event: ShipmentInstructionCancelledEvent) {
    return this.consumer.handleCancelled(event);
  }
}
