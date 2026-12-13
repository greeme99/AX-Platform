// APQP·PPAP Operation(DEC-QMS-WEB-046). 프로젝트·산출물·PPAP 작성·제출 qms:engineer, 게이트 승인·고객 결정 기록 qms:approver, 열람 READERS.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { ApqpQueryDto, CreateApqpProjectDto, CreatePpapDto, PpapDecisionDto, PpapQueryDto, ReasonDto, SetDeliverableDto, SubmitPpapDto, UpdatePpapDto } from "./apqp.dto";
import { ApqpService } from "./apqp.service";
import { PpapService } from "./ppap.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer", "qms:inspector"] as const;

@Controller()
export class ApqpController {
  constructor(private readonly apqp: ApqpService, private readonly ppap: PpapService) {}

  @Get("apqp-projects") @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: ApqpQueryDto) { return this.apqp.list(actorContext(r), q); }
  @Post("apqp-projects") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateApqpProjectDto) { return this.apqp.create(actorContext(r), d); }
  @Get("apqp-projects/:id") @RequireQmsRole(...READERS) get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.apqp.getOne(actorContext(r), id); }
  @Post("apqp-projects/:id/deliverables") @RequireQmsRole("qms:engineer") setDeliverable(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: SetDeliverableDto) { return this.apqp.setDeliverable(actorContext(r), id, v, d); }
  @Post("apqp-projects/:id/gates/approve") @RequireQmsRole("qms:approver") approveGate(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.apqp.approveGate(actorContext(r), id, v); }
  @Post("apqp-projects/:id/cancel") @RequireQmsRole("qms:engineer") cancel(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: ReasonDto) { return this.apqp.cancel(actorContext(r), id, v, d); }

  @Get("ppap-submissions") @RequireQmsRole(...READERS) listPpap(@Req() r: AuthenticatedRequest, @Query() q: PpapQueryDto) { return this.ppap.list(actorContext(r), q); }
  @Post("ppap-submissions") @RequireQmsRole("qms:engineer") createPpap(@Req() r: AuthenticatedRequest, @Body() d: CreatePpapDto) { return this.ppap.create(actorContext(r), d); }
  @Get("ppap-submissions/:id") @RequireQmsRole(...READERS) getPpap(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.ppap.getOne(actorContext(r), id); }
  @Patch("ppap-submissions/:id") @RequireQmsRole("qms:engineer") updatePpap(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: UpdatePpapDto) { return this.ppap.update(actorContext(r), id, v, d); }
  @Post("ppap-submissions/:id/submit") @RequireQmsRole("qms:engineer") submitPpap(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: SubmitPpapDto) { return this.ppap.submit(actorContext(r), id, v, d); }
  @Post("ppap-submissions/:id/decision") @RequireQmsRole("qms:approver") decidePpap(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: PpapDecisionDto) { return this.ppap.decide(actorContext(r), id, v, d); }
}
