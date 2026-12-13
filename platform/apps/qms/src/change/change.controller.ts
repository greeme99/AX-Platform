// 4M 변경관리 Operation(DEC-QMS-WEB-044). 요청·판정·시행·개정 연결 qms:engineer, 승인·반려 qms:approver, 종결 engineer·approver, 열람 READERS.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { ChangeRequestQueryDto, CloseChangeRequestDto, CreateChangeRequestDto, ImplementChangeRequestDto, LinkRevisionDto, PlmChangeQueryDto, RejectChangeRequestDto, UpdateChangeRequestDto } from "./change.dto";
import { ChangeService } from "./change.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer", "qms:inspector"] as const;

@Controller()
export class ChangeController {
  constructor(private readonly svc: ChangeService) {}

  @Get("change-requests") @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: ChangeRequestQueryDto) { return this.svc.list(actorContext(r), q); }
  @Post("change-requests") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateChangeRequestDto) { return this.svc.create(actorContext(r), d); }
  // 정적 경로는 :id보다 먼저 선언한다.
  @Get("change-requests/plm-changes") @RequireQmsRole(...READERS) plm(@Query() q: PlmChangeQueryDto) { return this.svc.plmChanges(q.status); }
  @Get("change-requests/:id") @RequireQmsRole(...READERS) get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.svc.getOne(actorContext(r), id); }
  @Patch("change-requests/:id") @RequireQmsRole("qms:engineer") update(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: UpdateChangeRequestDto) { return this.svc.update(actorContext(r), id, v, d); }
  @Post("change-requests/:id/submit") @RequireQmsRole("qms:engineer") submit(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.svc.submit(actorContext(r), id, v); }
  @Post("change-requests/:id/approve") @RequireQmsRole("qms:approver") approve(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.svc.approve(actorContext(r), id, v); }
  @Post("change-requests/:id/reject") @RequireQmsRole("qms:approver") reject(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: RejectChangeRequestDto) { return this.svc.reject(actorContext(r), id, v, d); }
  @Post("change-requests/:id/cancel") @RequireQmsRole("qms:engineer") cancel(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: RejectChangeRequestDto) { return this.svc.cancel(actorContext(r), id, v, d); }
  @Post("change-requests/:id/implement") @RequireQmsRole("qms:engineer") implement(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: ImplementChangeRequestDto) { return this.svc.implement(actorContext(r), id, v, d); }
  @Post("change-requests/:id/revisions") @RequireQmsRole("qms:engineer") link(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: LinkRevisionDto) { return this.svc.linkRevision(actorContext(r), id, v, d); }
  @Post("change-requests/:id/close") @RequireQmsRole("qms:engineer", "qms:approver") close(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: CloseChangeRequestDto) { return this.svc.close(actorContext(r), id, v, d); }
}
