// MDM Item CloudEvent를 OIDC 서비스 역할로 수신하는 내부 Endpoint다.
import type { ItemCreatedEvent, ItemDeactivatedEvent, ItemUpdatedEvent } from "@ax/event-schema";
import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import { RequireRole } from "../auth/require-role.decorator";
import { ItemReferenceConsumer } from "./item-reference.consumer";

@Controller("internal/events")
@RequireRole("operator")
export class ItemReferenceEventsController {
  constructor(private readonly consumer: ItemReferenceConsumer) {}
  @Post("mdm-item-upserted") @HttpCode(200) upserted(@Body() event: ItemCreatedEvent | ItemUpdatedEvent) { return this.consumer.handleUpsert(event); }
  @Post("mdm-item-deactivated") @HttpCode(200) deactivated(@Body() event: ItemDeactivatedEvent) { return this.consumer.handleDeactivated(event); }
}
