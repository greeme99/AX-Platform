// 내부감사(DEC-QMS-WEB-052) Operation을 서비스에 연결한다. 작성·변경 qms:engineer, 열람은 READERS.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Put, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { CreateInternalAuditPlanDto, InternalAuditPlanQueryDto, ReplaceAuditorsDto } from "./internal-audit.dto";
import { InternalAuditPlanService } from "./internal-audit.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

@Controller()
export class InternalAuditPlanController {
  constructor(private readonly audits: InternalAuditPlanService) {}

  @Get("audit-plans") @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: InternalAuditPlanQueryDto) { return this.audits.list(actorContext(r), q); }
  @Post("audit-plans") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateInternalAuditPlanDto) { return this.audits.create(actorContext(r), d); }
  @Get("audit-plans/:id") @RequireQmsRole(...READERS) get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.audits.get(actorContext(r), id); }
  @Put("audit-plans/:id/auditors") @RequireQmsRole("qms:engineer") auditors(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: ReplaceAuditorsDto) { return this.audits.replaceAuditors(actorContext(r), id, v, d); }
  @Post("audit-plans/:id/cancel") @RequireQmsRole("qms:engineer") cancel(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.audits.cancel(actorContext(r), id, v); }
}
