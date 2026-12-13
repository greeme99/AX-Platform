// DEC-QMS-WEB-008 추적 연결 3개 Operation을 Genealogy 서비스에 연결한다.
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { CreateTraceLinkDto, TraceQueryDto, VoidTraceLinkDto } from "./genealogy.dto";
import { GenealogyService } from "./genealogy.service";

@Controller("trace-links")
export class GenealogyController {
  constructor(private readonly genealogy: GenealogyService) {}

  @Post() @RequireQmsRole("qms:inspector") create(@Req() r: AuthenticatedRequest, @Body() d: CreateTraceLinkDto) { return this.genealogy.create(actorContext(r), d); }
  @Post(":id/void") @RequireQmsRole("qms:engineer") void(@Req() r: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string, @Body() d: VoidTraceLinkDto) { return this.genealogy.void(actorContext(r), id, d.reason); }
  @Get("trace") trace(@Req() r: AuthenticatedRequest, @Query() q: TraceQueryDto) { return this.genealogy.trace(actorContext(r), q); }
}
