// P7 내부감사·지적사항·통합 조치 Operation을 Audit 서비스에 연결한다. 감사 실시·지적은 qms:reviewer(감사원), 지적·감사 종결은 qms:approver, 조치 완료는 담당자 본인, 검증은 qms:reviewer.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { ActionQueryDto, AnswerItemDto, AuditQueryDto, CancelActionDto, CompleteActionDto, CreateActionDto, CreateAuditDto, CreateFindingDto, FindingQueryDto, VerifyActionDto } from "./audit.dto";
import { AuditService } from "./audit.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;
// 조치 담당자는 현장 검사원일 수도 있어 조치 조회·완료는 모든 QMS 역할에 연다(완료는 서비스에서 담당자 본인만).
const ANY = ["qms:inspector", ...READERS] as const;

@Controller()
export class AuditController {
  constructor(private readonly audits: AuditService) {}

  @Get("audits") @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: AuditQueryDto) { return this.audits.listAudits(actorContext(r), q); }
  @Post("audits") @RequireQmsRole("qms:reviewer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateAuditDto) { return this.audits.createAudit(actorContext(r), d); }
  @Get("audits/:id") @RequireQmsRole(...READERS) get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.audits.getAudit(actorContext(r), id); }
  @Post("audits/:id/start") @RequireQmsRole("qms:reviewer") start(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.audits.startAudit(actorContext(r), id, v); }
  @Post("audits/:id/checklist/:code") @RequireQmsRole("qms:reviewer") answer(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Param("code") code: string, @Headers("if-match-version") v: string, @Body() d: AnswerItemDto) { return this.audits.answerItem(actorContext(r), id, code, v, d); }
  @Post("audits/:id/findings") @RequireQmsRole("qms:reviewer") finding(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: CreateFindingDto) { return this.audits.addFinding(actorContext(r), id, v, d); }
  @Post("audits/:id/complete") @RequireQmsRole("qms:reviewer") complete(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.audits.completeAudit(actorContext(r), id, v); }
  @Post("audits/:id/close") @RequireQmsRole("qms:approver") close(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.audits.closeAudit(actorContext(r), id, v); }

  @Get("audit-findings") @RequireQmsRole(...READERS) findings(@Req() r: AuthenticatedRequest, @Query() q: FindingQueryDto) { return this.audits.listFindings(actorContext(r), q); }
  @Post("audit-findings/:id/close") @RequireQmsRole("qms:approver") closeFinding(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.audits.closeFinding(actorContext(r), id, v); }

  @Get("actions") @RequireQmsRole(...ANY) actions(@Req() r: AuthenticatedRequest, @Query() q: ActionQueryDto) { return this.audits.listActions(actorContext(r), q); }
  @Post("actions") @RequireQmsRole("qms:engineer", "qms:reviewer", "qms:approver") createAction(@Req() r: AuthenticatedRequest, @Body() d: CreateActionDto) { return this.audits.createAction(actorContext(r), d); }
  @Get("actions/:id") @RequireQmsRole(...ANY) action(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.audits.getAction(actorContext(r), id); }
  @Post("actions/:id/complete") @RequireQmsRole(...ANY) completeAction(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: CompleteActionDto) { return this.audits.completeAction(actorContext(r), id, v, d); }
  @Post("actions/:id/verify") @RequireQmsRole("qms:reviewer") verify(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: VerifyActionDto) { return this.audits.verifyAction(actorContext(r), id, v, d); }
  @Post("actions/:id/cancel") @RequireQmsRole("qms:approver") cancel(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: CancelActionDto) { return this.audits.cancelAction(actorContext(r), id, v, d); }
}
