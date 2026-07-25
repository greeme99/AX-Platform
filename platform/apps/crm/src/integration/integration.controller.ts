// G3 Mock·Shadow Event 수신과 Outbox Relay 검증 접점을 제공한다.
import { Body, Controller, Post } from "@nestjs/common";
import { RequireCrmRole } from "../auth/crm-auth";
import { IntegrationService, type CloudEventInput } from "./integration.service";

@Controller("internal")
@RequireCrmRole("crm:admin")
export class IntegrationController {
  constructor(private readonly integration: IntegrationService) {}
  @Post("events") consume(@Body() event: CloudEventInput) { return this.integration.consume(event); }
  @Post("outbox/relay") relay() { return this.integration.relayShadow(); }
}
