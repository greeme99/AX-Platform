// 내부감사(DEC-QMS-WEB-052) Operation을 서비스에 연결한다. 계획 작성·변경 qms:engineer, 열람은 READERS, 수행은 CONDUCT 역할 + 서비스에서 배정된 감사원 확인.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Put, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { AnswerAuditItemDto, AuditCapaDto, AuditFindingDto, AuditReportDto, CreateInternalAuditPlanDto, InternalAuditPlanQueryDto, ReplaceAuditorsDto } from "./internal-audit.dto";
import { InternalAuditPlanService } from "./internal-audit.service";

const uuid = new ParseUUIDPipe();
const CONDUCT = ["qms:engineer", "qms:reviewer", "qms:approver"] as const;
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

@Controller()
export class InternalAuditPlanController {
  constructor(private readonly audits: InternalAuditPlanService) {}

  @Get("audit-plans") @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: InternalAuditPlanQueryDto) { return this.audits.list(actorContext(r), q); }
  @Post("audit-plans") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateInternalAuditPlanDto) { return this.audits.create(actorContext(r), d); }
  @Get("audit-plans/:id") @RequireQmsRole(...READERS) get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.audits.get(actorContext(r), id); }
  @Put("audit-plans/:id/auditors") @RequireQmsRole("qms:engineer") auditors(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: ReplaceAuditorsDto) { return this.audits.replaceAuditors(actorContext(r), id, v, d); }
  @Post("audit-plans/:id/cancel") @RequireQmsRole("qms:engineer") cancel(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.audits.cancel(actorContext(r), id, v); }
  @Post("audit-plans/:id/start") @RequireQmsRole(...CONDUCT) start(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.audits.start(actorContext(r), id, v); }
  @Post("audit-plans/:id/checklist/:code") @RequireQmsRole(...CONDUCT) answer(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Param("code") code: string, @Headers("if-match-version") v: string, @Body() d: AnswerAuditItemDto) { return this.audits.answer(actorContext(r), id, code, v, d); }
  @Post("audit-plans/:id/findings") @RequireQmsRole(...CONDUCT) finding(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: AuditFindingDto) { return this.audits.addFinding(actorContext(r), id, v, d); }
  @Post("audit-plans/:id/complete") @RequireQmsRole(...CONDUCT) complete(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.audits.complete(actorContext(r), id, v); }
  @Post("audit-plans/:id/findings/:no/capa") @RequireQmsRole(...CONDUCT) capa(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Param("no") no: string, @Headers("if-match-version") v: string, @Body() d: AuditCapaDto) { return this.audits.toCapa(actorContext(r), id, no, v, d); }
  @Put("audit-plans/:id/report") @RequireQmsRole(...CONDUCT) report(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: AuditReportDto) { return this.audits.writeReport(actorContext(r), id, v, d); }
  @Post("audit-plans/:id/close") @RequireQmsRole("qms:approver") close(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.audits.close(actorContext(r), id, v); }
}
