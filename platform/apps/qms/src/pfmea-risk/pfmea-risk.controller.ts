// PFMEA 위험(DEC-QMS-WEB-054) Operation을 서비스에 연결한다. 열람은 READERS.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { ActionQueryDto, CancelPfmeaActionDto, CompletePfmeaActionDto, CreatePfmeaActionDto, CreateRowLinkDto, FeedbackQueryDto, LinkQueryDto, RiskQueryDto } from "./pfmea-risk.dto";
import { PfmeaRiskService } from "./pfmea-risk.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

@Controller()
export class PfmeaRiskController {
  constructor(private readonly risks: PfmeaRiskService) {}

  @Get("pfmeas/:id/risk") @RequireQmsRole(...READERS) risk(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Query() q: RiskQueryDto) { return this.risks.risk(actorContext(r), id, q); }

  @Get("pfmeas/:id/actions") @RequireQmsRole(...READERS) actions(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Query() q: ActionQueryDto) { return this.risks.listActions(actorContext(r), id, q); }
  @Post("pfmeas/:id/actions") @RequireQmsRole("qms:engineer") createAction(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: CreatePfmeaActionDto) { return this.risks.createAction(actorContext(r), id, d); }
  @Post("pfmea-actions/:id/complete") @RequireQmsRole("qms:engineer") complete(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: CompletePfmeaActionDto) { return this.risks.completeAction(actorContext(r), id, v, d); }
  @Post("pfmea-actions/:id/cancel") @RequireQmsRole("qms:engineer") cancel(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: CancelPfmeaActionDto) { return this.risks.cancelAction(actorContext(r), id, v, d); }

  @Get("pfmeas/:id/row-links") @RequireQmsRole(...READERS) links(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Query() q: LinkQueryDto) { return this.risks.listLinks(actorContext(r), id, q); }
  @Post("pfmeas/:id/row-links") @RequireQmsRole("qms:engineer") createLink(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: CreateRowLinkDto) { return this.risks.createLink(actorContext(r), id, d); }
  @Get("pfmeas/:id/feedback") @RequireQmsRole(...READERS) feedback(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Query() q: FeedbackQueryDto) { return this.risks.feedback(actorContext(r), id, q); }
}
