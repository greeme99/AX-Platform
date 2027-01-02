// MES·ERP 수신 API(DEC-QMS-WEB-058-1). 수신은 MES 계정(검사원)·엔지니어, 재처리는 엔지니어·승인자, 조회는 열람 역할 + 검사원.
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { InboundEventDto, InboundQueryDto } from "./integration.dto";
import { IntegrationService } from "./integration.service";

const READERS = ["qms:inspector", "qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;
const uuid = new ParseUUIDPipe();

@Controller("integrations/inbound")
export class IntegrationController {
  constructor(private readonly integration: IntegrationService) {}
  @Post() @RequireQmsRole("qms:inspector", "qms:engineer") async receive(@Req() r: AuthenticatedRequest, @Body() d: InboundEventDto, @Res({ passthrough: true }) res: Response) {
    const { created, event } = await this.integration.receive(actorContext(r), d);
    res.status(created ? 201 : 200);
    return event;
  }
  @Get() @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: InboundQueryDto) { return this.integration.list(actorContext(r), q); }
  @Get(":id") @RequireQmsRole(...READERS) get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.integration.get(actorContext(r), id); }
  @Post(":id/reprocess") @RequireQmsRole("qms:engineer", "qms:approver") reprocess(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.integration.reprocess(actorContext(r), id); }
}
